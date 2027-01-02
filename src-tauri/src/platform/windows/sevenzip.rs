//! 7z.dll 的最小只读 COM 封装。
//!
//! 只使用 `CreateObject` / `GetNumberOfFormats` / `GetHandlerProperty2`
//! 与 `IInArchive`、流和回调接口，把归档中的图片流式解压到调用方指定的目录。
//! 不实现压缩、密码、分卷和取消，避免把不必要的能力带进桌面端。

use std::{
    collections::HashMap,
    ffi::c_void,
    fs::File,
    io::{self, Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    ptr::null_mut,
    sync::{
        atomic::{AtomicU32, Ordering},
        Mutex, OnceLock,
    },
    time::{SystemTime, UNIX_EPOCH},
};

use libloading::Library;

type HResult = i32;
const S_OK: HResult = 0;
const E_FAIL: HResult = 0x8000_4005u32 as i32;
const E_NOINTERFACE: HResult = 0x8000_4002u32 as i32;
const E_INVALIDARG: HResult = 0x8007_0057u32 as i32;
const STG_E_INVALIDFUNCTION: HResult = 0x8003_0001u32 as i32;
const STG_E_SEEKERROR: HResult = 0x8003_0019u32 as i32;

#[repr(C)]
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
struct Guid {
    data1: u32,
    data2: u16,
    data3: u16,
    data4: [u8; 8],
}

impl Guid {
    const fn sevenzip(group: u8, id: u8) -> Self {
        Self {
            data1: 0x2317_0F69,
            data2: 0x40C1,
            data3: 0x278A,
            data4: [0, 0, 0, group, 0, id, 0, 0],
        }
    }
}

const IID_IUNKNOWN: Guid = Guid {
    data1: 0,
    data2: 0,
    data3: 0,
    data4: [0xC0, 0, 0, 0, 0, 0, 0, 0x46],
};
const IID_IPROGRESS: Guid = Guid::sevenzip(0x00, 0x05);
const IID_ISEQUENTIAL_IN_STREAM: Guid = Guid::sevenzip(0x03, 0x01);
const IID_ISEQUENTIAL_OUT_STREAM: Guid = Guid::sevenzip(0x03, 0x02);
const IID_IIN_STREAM: Guid = Guid::sevenzip(0x03, 0x03);
const IID_IOUT_STREAM: Guid = Guid::sevenzip(0x03, 0x04);
const IID_IARCHIVE_OPEN_CALLBACK: Guid = Guid::sevenzip(0x06, 0x10);
const IID_IARCHIVE_EXTRACT_CALLBACK: Guid = Guid::sevenzip(0x06, 0x20);
const IID_IIN_ARCHIVE: Guid = Guid::sevenzip(0x06, 0x60);
const IID_ISET_PROPERTIES: Guid = Guid::sevenzip(0x06, 0x03);
const IID_IARCHIVE_UPDATE_CALLBACK: Guid = Guid::sevenzip(0x06, 0x80);
const IID_IOUT_ARCHIVE: Guid = Guid::sevenzip(0x06, 0xA0);

// NArchive::NHandlerPropID
const K_NAME: u32 = 0;
const K_CLASS_ID: u32 = 1;
const K_EXTENSION: u32 = 2;

// NArchive::NItemPropID
const KPID_PATH: u32 = 3;
const KPID_IS_DIR: u32 = 6;
const KPID_SIZE: u32 = 7;
const KPID_ATTRIB: u32 = 9;
const KPID_MTIME: u32 = 12;
const KPID_ENCRYPTED: u32 = 15;
const KPID_IS_ANTI: u32 = 21;

const VT_BSTR: u16 = 8;
const VT_BOOL: u16 = 11;
const VT_UI4: u16 = 19;
const VT_UI8: u16 = 21;
const VT_LPWSTR: u16 = 31;
const VT_FILETIME: u16 = 64;

#[repr(C)]
#[derive(Clone, Copy)]
struct PropVariant {
    vt: u16,
    reserved1: u16,
    reserved2: u16,
    reserved3: u16,
    data: [u64; 2],
}

impl Default for PropVariant {
    fn default() -> Self {
        Self {
            vt: 0,
            reserved1: 0,
            reserved2: 0,
            reserved3: 0,
            data: [0, 0],
        }
    }
}

impl PropVariant {
    fn clear(&mut self) {
        // PROPVARIANT 由 ole32 按自身类型释放，覆盖 BSTR/LPWSTR 等 7z.dll 返回值。
        unsafe {
            PropVariantClear(self);
        }
        *self = Self::default();
    }

    fn bool_value(&mut self) -> bool {
        let value = self.vt == VT_BOOL && (self.data[0] & 0xFFFF) != 0;
        self.clear();
        value
    }

    fn string_value(&mut self) -> String {
        let value = match self.vt {
            VT_BSTR => bstr_to_string(self.data[0] as *const u16),
            VT_LPWSTR => lpwstr_to_string(self.data[0] as *const u16),
            _ => String::new(),
        };
        self.clear();
        value
    }

    fn class_id_value(&mut self) -> Option<Guid> {
        if self.vt != VT_BSTR || self.data[0] == 0 {
            self.clear();
            return None;
        }
        let pointer = self.data[0] as *const u16;
        let bytes = bstr_bytes(pointer);
        let result = if bytes.len() >= 16 {
            Some(Guid {
                data1: u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]),
                data2: u16::from_le_bytes([bytes[4], bytes[5]]),
                data3: u16::from_le_bytes([bytes[6], bytes[7]]),
                data4: [
                    bytes[8], bytes[9], bytes[10], bytes[11], bytes[12], bytes[13], bytes[14],
                    bytes[15],
                ],
            })
        } else {
            None
        };
        self.clear();
        result
    }

    fn with_bool(value: bool) -> Self {
        Self {
            vt: VT_BOOL,
            data: [if value { u64::MAX } else { 0 }, 0],
            ..Self::default()
        }
    }

    fn with_u32(value: u32) -> Self {
        Self {
            vt: VT_UI4,
            data: [value as u64, 0],
            ..Self::default()
        }
    }

    fn with_u64(value: u64) -> Self {
        Self {
            vt: VT_UI8,
            data: [value, 0],
            ..Self::default()
        }
    }

    fn with_filetime(value: u64) -> Self {
        Self {
            vt: VT_FILETIME,
            data: [value, 0],
            ..Self::default()
        }
    }

    fn with_bstr(value: &str) -> Self {
        let units: Vec<u16> = value.encode_utf16().collect();
        let input = if units.is_empty() {
            std::ptr::null()
        } else {
            units.as_ptr()
        };
        let pointer = unsafe { SysAllocStringLen(input, units.len() as u32) };
        if pointer.is_null() {
            return Self::default();
        }
        Self {
            vt: VT_BSTR,
            data: [pointer as usize as u64, 0],
            ..Self::default()
        }
    }
}

#[link(name = "ole32")]
extern "system" {
    fn PropVariantClear(pvar: *mut PropVariant) -> HResult;
}

#[link(name = "oleaut32")]
extern "system" {
    fn SysAllocStringLen(psz: *const u16, length: u32) -> *mut u16;
}

fn bstr_bytes(pointer: *const u16) -> &'static [u8] {
    if pointer.is_null() {
        return &[];
    }
    unsafe {
        let byte_length = *(pointer as *const u32).offset(-1) as usize;
        std::slice::from_raw_parts(pointer as *const u8, byte_length)
    }
}

fn bstr_to_string(pointer: *const u16) -> String {
    if pointer.is_null() {
        return String::new();
    }
    let bytes = bstr_bytes(pointer);
    let units: Vec<u16> = bytes
        .chunks_exact(2)
        .map(|pair| u16::from_le_bytes([pair[0], pair[1]]))
        .collect();
    String::from_utf16_lossy(&units)
}

fn lpwstr_to_string(pointer: *const u16) -> String {
    if pointer.is_null() {
        return String::new();
    }
    let mut length = 0usize;
    unsafe {
        while *pointer.add(length) != 0 && length < 32768 {
            length += 1;
        }
        String::from_utf16_lossy(std::slice::from_raw_parts(pointer, length))
    }
}

type QueryInterfaceFn =
    unsafe extern "system" fn(*mut c_void, *const Guid, *mut *mut c_void) -> HResult;
type AddRefFn = unsafe extern "system" fn(*mut c_void) -> u32;
type ReleaseFn = unsafe extern "system" fn(*mut c_void) -> u32;

#[repr(C)]
struct UnknownVtbl {
    query_interface: QueryInterfaceFn,
    add_ref: AddRefFn,
    release: ReleaseFn,
}

trait ComImplementation: Sized + 'static {
    const IIDS: &'static [Guid];
    fn vtable() -> *const c_void;
}

#[repr(C)]
struct ComObject<T: ComImplementation> {
    vtable: *const c_void,
    references: AtomicU32,
    inner: T,
}

impl<T: ComImplementation> ComObject<T> {
    fn into_raw(inner: T) -> *mut c_void {
        Box::into_raw(Box::new(Self {
            vtable: T::vtable(),
            references: AtomicU32::new(1),
            inner,
        })) as *mut c_void
    }

    unsafe fn from_raw<'a>(pointer: *mut c_void) -> &'a mut Self {
        unsafe { &mut *(pointer as *mut Self) }
    }
}

unsafe extern "system" fn com_query_interface<T: ComImplementation>(
    pointer: *mut c_void,
    iid: *const Guid,
    output: *mut *mut c_void,
) -> HResult {
    unsafe {
        if output.is_null() || iid.is_null() {
            return E_INVALIDARG;
        }
        let object = ComObject::<T>::from_raw(pointer);
        let requested = &*iid;
        if *requested == IID_IUNKNOWN || T::IIDS.contains(requested) {
            object.references.fetch_add(1, Ordering::SeqCst);
            *output = pointer;
            S_OK
        } else {
            *output = null_mut();
            E_NOINTERFACE
        }
    }
}

unsafe extern "system" fn com_add_ref<T: ComImplementation>(pointer: *mut c_void) -> u32 {
    unsafe {
        ComObject::<T>::from_raw(pointer)
            .references
            .fetch_add(1, Ordering::SeqCst)
            + 1
    }
}

unsafe extern "system" fn com_release<T: ComImplementation>(pointer: *mut c_void) -> u32 {
    unsafe {
        let object = ComObject::<T>::from_raw(pointer);
        let previous = object.references.fetch_sub(1, Ordering::SeqCst);
        if previous == 1 {
            drop(Box::from_raw(pointer as *mut ComObject<T>));
            0
        } else {
            previous - 1
        }
    }
}

struct ComPtr(*mut c_void);

impl ComPtr {
    fn new<T: ComImplementation>(inner: T) -> Self {
        Self(ComObject::into_raw(inner))
    }

    fn raw(&self) -> *mut c_void {
        self.0
    }

    fn into_raw(self) -> *mut c_void {
        let pointer = self.0;
        std::mem::forget(self);
        pointer
    }
}

impl Drop for ComPtr {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe {
                let vtable = &**(self.0 as *const *const UnknownVtbl);
                (vtable.release)(self.0);
            }
        }
    }
}

fn seek_from(offset: i64, origin: u32) -> Option<SeekFrom> {
    match origin {
        0 => Some(SeekFrom::Start(offset as u64)),
        1 => Some(SeekFrom::Current(offset)),
        2 => Some(SeekFrom::End(offset)),
        _ => None,
    }
}

// ---------------------------------------------------------------- file input stream

struct FileInStream {
    file: Mutex<File>,
}

#[repr(C)]
struct InStreamVtbl {
    unknown: UnknownVtbl,
    read: unsafe extern "system" fn(*mut c_void, *mut c_void, u32, *mut u32) -> HResult,
    seek: unsafe extern "system" fn(*mut c_void, i64, u32, *mut u64) -> HResult,
}

static FILE_IN_STREAM_VTABLE: InStreamVtbl = InStreamVtbl {
    unknown: UnknownVtbl {
        query_interface: com_query_interface::<FileInStream>,
        add_ref: com_add_ref::<FileInStream>,
        release: com_release::<FileInStream>,
    },
    read: file_in_read,
    seek: file_in_seek,
};

impl ComImplementation for FileInStream {
    const IIDS: &'static [Guid] = &[IID_ISEQUENTIAL_IN_STREAM, IID_IIN_STREAM];
    fn vtable() -> *const c_void {
        &FILE_IN_STREAM_VTABLE as *const _ as *const c_void
    }
}

unsafe extern "system" fn file_in_read(
    pointer: *mut c_void,
    output: *mut c_void,
    size: u32,
    processed: *mut u32,
) -> HResult {
    unsafe {
        if !processed.is_null() {
            *processed = 0;
        }
        if size == 0 {
            return S_OK;
        }
        if output.is_null() {
            return E_INVALIDARG;
        }
        let stream = &mut ComObject::<FileInStream>::from_raw(pointer).inner;
        let Ok(mut file) = stream.file.lock() else {
            return E_FAIL;
        };
        let buffer = std::slice::from_raw_parts_mut(output as *mut u8, size as usize);
        loop {
            match file.read(buffer) {
                Ok(read) => {
                    if !processed.is_null() {
                        *processed = read as u32;
                    }
                    return S_OK;
                }
                Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
                Err(_) => return E_FAIL,
            }
        }
    }
}

unsafe extern "system" fn file_in_seek(
    pointer: *mut c_void,
    offset: i64,
    origin: u32,
    new_position: *mut u64,
) -> HResult {
    unsafe {
        let stream = &mut ComObject::<FileInStream>::from_raw(pointer).inner;
        let Some(seek) = seek_from(offset, origin) else {
            return STG_E_INVALIDFUNCTION;
        };
        let Ok(mut file) = stream.file.lock() else {
            return E_FAIL;
        };
        match file.seek(seek) {
            Ok(position) => {
                if !new_position.is_null() {
                    *new_position = position;
                }
                S_OK
            }
            Err(_) => STG_E_SEEKERROR,
        }
    }
}

// ---------------------------------------------------------------- file output stream

struct FileOutStream {
    file: Mutex<File>,
}

#[repr(C)]
struct OutStreamVtbl {
    unknown: UnknownVtbl,
    write: unsafe extern "system" fn(*mut c_void, *const c_void, u32, *mut u32) -> HResult,
    seek: unsafe extern "system" fn(*mut c_void, i64, u32, *mut u64) -> HResult,
    set_size: unsafe extern "system" fn(*mut c_void, u64) -> HResult,
}

static FILE_OUT_STREAM_VTABLE: OutStreamVtbl = OutStreamVtbl {
    unknown: UnknownVtbl {
        query_interface: com_query_interface::<FileOutStream>,
        add_ref: com_add_ref::<FileOutStream>,
        release: com_release::<FileOutStream>,
    },
    write: file_out_write,
    seek: file_out_seek,
    set_size: file_out_set_size,
};

impl ComImplementation for FileOutStream {
    const IIDS: &'static [Guid] = &[IID_ISEQUENTIAL_OUT_STREAM, IID_IOUT_STREAM];
    fn vtable() -> *const c_void {
        &FILE_OUT_STREAM_VTABLE as *const _ as *const c_void
    }
}

unsafe extern "system" fn file_out_write(
    pointer: *mut c_void,
    input: *const c_void,
    size: u32,
    processed: *mut u32,
) -> HResult {
    unsafe {
        if !processed.is_null() {
            *processed = 0;
        }
        if size == 0 {
            return S_OK;
        }
        if input.is_null() {
            return E_INVALIDARG;
        }
        let stream = &mut ComObject::<FileOutStream>::from_raw(pointer).inner;
        let Ok(mut file) = stream.file.lock() else {
            return E_FAIL;
        };
        let buffer = std::slice::from_raw_parts(input as *const u8, size as usize);
        match file.write_all(buffer) {
            Ok(()) => {
                if !processed.is_null() {
                    *processed = size;
                }
                S_OK
            }
            Err(_) => E_FAIL,
        }
    }
}

unsafe extern "system" fn file_out_seek(
    pointer: *mut c_void,
    offset: i64,
    origin: u32,
    new_position: *mut u64,
) -> HResult {
    unsafe {
        let stream = &mut ComObject::<FileOutStream>::from_raw(pointer).inner;
        let Some(seek) = seek_from(offset, origin) else {
            return STG_E_INVALIDFUNCTION;
        };
        let Ok(mut file) = stream.file.lock() else {
            return E_FAIL;
        };
        match file.seek(seek) {
            Ok(position) => {
                if !new_position.is_null() {
                    *new_position = position;
                }
                S_OK
            }
            Err(_) => STG_E_SEEKERROR,
        }
    }
}

unsafe extern "system" fn file_out_set_size(pointer: *mut c_void, size: u64) -> HResult {
    unsafe {
        let stream = &mut ComObject::<FileOutStream>::from_raw(pointer).inner;
        let Ok(file) = stream.file.lock() else {
            return E_FAIL;
        };
        if file.set_len(size).is_ok() {
            S_OK
        } else {
            E_FAIL
        }
    }
}

// ---------------------------------------------------------------- open callback

struct OpenCallback;

#[repr(C)]
struct OpenCallbackVtbl {
    unknown: UnknownVtbl,
    set_total: unsafe extern "system" fn(*mut c_void, *const u64, *const u64) -> HResult,
    set_completed: unsafe extern "system" fn(*mut c_void, *const u64, *const u64) -> HResult,
}

static OPEN_CALLBACK_VTABLE: OpenCallbackVtbl = OpenCallbackVtbl {
    unknown: UnknownVtbl {
        query_interface: com_query_interface::<OpenCallback>,
        add_ref: com_add_ref::<OpenCallback>,
        release: com_release::<OpenCallback>,
    },
    set_total: open_callback_progress,
    set_completed: open_callback_progress,
};

impl ComImplementation for OpenCallback {
    const IIDS: &'static [Guid] = &[IID_IARCHIVE_OPEN_CALLBACK];
    fn vtable() -> *const c_void {
        &OPEN_CALLBACK_VTABLE as *const _ as *const c_void
    }
}

unsafe extern "system" fn open_callback_progress(
    _pointer: *mut c_void,
    _files: *const u64,
    _bytes: *const u64,
) -> HResult {
    S_OK
}

// ---------------------------------------------------------------- extract callback

struct ExtractState {
    paths: HashMap<u32, PathBuf>,
    current: Option<u32>,
    errors: Vec<String>,
}

struct ExtractCallback {
    state: Mutex<ExtractState>,
}

#[repr(C)]
struct ExtractCallbackVtbl {
    unknown: UnknownVtbl,
    set_total: unsafe extern "system" fn(*mut c_void, u64) -> HResult,
    set_completed: unsafe extern "system" fn(*mut c_void, *const u64) -> HResult,
    get_stream: unsafe extern "system" fn(*mut c_void, u32, *mut *mut c_void, i32) -> HResult,
    prepare_operation: unsafe extern "system" fn(*mut c_void, i32) -> HResult,
    set_operation_result: unsafe extern "system" fn(*mut c_void, i32) -> HResult,
}

static EXTRACT_CALLBACK_VTABLE: ExtractCallbackVtbl = ExtractCallbackVtbl {
    unknown: UnknownVtbl {
        query_interface: com_query_interface::<ExtractCallback>,
        add_ref: com_add_ref::<ExtractCallback>,
        release: com_release::<ExtractCallback>,
    },
    set_total: extract_progress,
    set_completed: extract_completed,
    get_stream: extract_get_stream,
    prepare_operation: extract_prepare,
    set_operation_result: extract_result,
};

impl ComImplementation for ExtractCallback {
    const IIDS: &'static [Guid] = &[IID_IPROGRESS, IID_IARCHIVE_EXTRACT_CALLBACK];
    fn vtable() -> *const c_void {
        &EXTRACT_CALLBACK_VTABLE as *const _ as *const c_void
    }
}

unsafe extern "system" fn extract_progress(_pointer: *mut c_void, _total: u64) -> HResult {
    S_OK
}

unsafe extern "system" fn extract_completed(
    _pointer: *mut c_void,
    _completed: *const u64,
) -> HResult {
    S_OK
}

unsafe extern "system" fn extract_prepare(_pointer: *mut c_void, _mode: i32) -> HResult {
    S_OK
}

unsafe extern "system" fn extract_get_stream(
    pointer: *mut c_void,
    index: u32,
    output: *mut *mut c_void,
    mode: i32,
) -> HResult {
    unsafe {
        if output.is_null() {
            return E_INVALIDARG;
        }
        *output = null_mut();
        let callback = &mut ComObject::<ExtractCallback>::from_raw(pointer).inner;
        let Ok(mut state) = callback.state.lock() else {
            return E_FAIL;
        };
        let Some(path) = state.paths.get(&index).cloned() else {
            return S_OK;
        };
        state.current = Some(index);
        if mode != 0 {
            return S_OK;
        }
        let file = match File::create(&path) {
            Ok(file) => file,
            Err(error) => {
                state.errors.push(format!(
                    "failed to write cache file {}: {error}",
                    path.display()
                ));
                return E_FAIL;
            }
        };
        drop(state);
        let stream = ComPtr::new(FileOutStream {
            file: Mutex::new(file),
        });
        *output = stream.into_raw();
        S_OK
    }
}

unsafe extern "system" fn extract_result(pointer: *mut c_void, result: i32) -> HResult {
    unsafe {
        let callback = &mut ComObject::<ExtractCallback>::from_raw(pointer).inner;
        let Ok(mut state) = callback.state.lock() else {
            return E_FAIL;
        };
        if let Some(index) = state.current.take() {
            if result != 0 {
                state
                    .errors
                    .push(format!("item {index} extraction failed (code {result})"));
            }
        } else if result != 0 {
            state
                .errors
                .push(format!("7z.dll extraction failed (code {result})"));
        }
        S_OK
    }
}

// ---------------------------------------------------------------- IInArchive

#[repr(C)]
struct InArchiveVtbl {
    unknown: UnknownVtbl,
    open: unsafe extern "system" fn(*mut c_void, *mut c_void, *const u64, *mut c_void) -> HResult,
    close: unsafe extern "system" fn(*mut c_void) -> HResult,
    get_number_of_items: unsafe extern "system" fn(*mut c_void, *mut u32) -> HResult,
    get_property: unsafe extern "system" fn(*mut c_void, u32, u32, *mut PropVariant) -> HResult,
    extract: unsafe extern "system" fn(*mut c_void, *const u32, u32, i32, *mut c_void) -> HResult,
    get_archive_property: unsafe extern "system" fn(*mut c_void, u32, *mut PropVariant) -> HResult,
}

struct InArchive {
    pointer: ComPtr,
    opened: bool,
}

impl InArchive {
    fn new(pointer: ComPtr) -> Self {
        Self {
            pointer,
            opened: false,
        }
    }

    unsafe fn vtable(&self) -> &InArchiveVtbl {
        unsafe { &**(self.pointer.raw() as *const *const InArchiveVtbl) }
    }

    fn open(&mut self, stream: &ComPtr, callback: &ComPtr) -> HResult {
        let maximum_check: u64 = 1 << 22;
        let result = unsafe {
            (self.vtable().open)(
                self.pointer.raw(),
                stream.raw(),
                &maximum_check,
                callback.raw(),
            )
        };
        self.opened = result == S_OK;
        result
    }

    fn close(&mut self) {
        if self.opened {
            unsafe {
                (self.vtable().close)(self.pointer.raw());
            }
            self.opened = false;
        }
    }

    fn item_count(&self) -> u32 {
        let mut count = 0;
        unsafe {
            (self.vtable().get_number_of_items)(self.pointer.raw(), &mut count);
        }
        count
    }

    fn property(&self, index: u32, property_id: u32) -> PropVariant {
        let mut value = PropVariant::default();
        let result = unsafe {
            (self.vtable().get_property)(self.pointer.raw(), index, property_id, &mut value)
        };
        if result == S_OK {
            value
        } else {
            value.clear();
            PropVariant::default()
        }
    }

    fn property_string(&self, index: u32, property_id: u32) -> String {
        self.property(index, property_id).string_value()
    }

    fn property_bool(&self, index: u32, property_id: u32) -> bool {
        self.property(index, property_id).bool_value()
    }

    fn extract(&self, indices: &[u32], callback: &ComPtr) -> HResult {
        unsafe {
            (self.vtable().extract)(
                self.pointer.raw(),
                indices.as_ptr(),
                indices.len() as u32,
                0,
                callback.raw(),
            )
        }
    }
}

impl Drop for InArchive {
    fn drop(&mut self) {
        self.close();
    }
}

// ---------------------------------------------------------------- write archive

struct UpdateItem {
    path: PathBuf,
    name: String,
    size: u64,
    modified: Option<u64>,
}

struct UpdateCallback {
    entries: Vec<UpdateItem>,
    errors: Mutex<Vec<String>>,
}

#[repr(C)]
struct UpdateCallbackVtbl {
    unknown: UnknownVtbl,
    set_total: unsafe extern "system" fn(*mut c_void, u64) -> HResult,
    set_completed: unsafe extern "system" fn(*mut c_void, *const u64) -> HResult,
    get_update_item_info:
        unsafe extern "system" fn(*mut c_void, u32, *mut i32, *mut i32, *mut u32) -> HResult,
    get_property: unsafe extern "system" fn(*mut c_void, u32, u32, *mut PropVariant) -> HResult,
    get_stream: unsafe extern "system" fn(*mut c_void, u32, *mut *mut c_void) -> HResult,
    set_operation_result: unsafe extern "system" fn(*mut c_void, i32) -> HResult,
}

static UPDATE_CALLBACK_VTABLE: UpdateCallbackVtbl = UpdateCallbackVtbl {
    unknown: UnknownVtbl {
        query_interface: com_query_interface::<UpdateCallback>,
        add_ref: com_add_ref::<UpdateCallback>,
        release: com_release::<UpdateCallback>,
    },
    set_total: update_progress,
    set_completed: update_completed,
    get_update_item_info: update_get_item_info,
    get_property: update_get_property,
    get_stream: update_get_stream,
    set_operation_result: update_set_operation_result,
};

impl ComImplementation for UpdateCallback {
    const IIDS: &'static [Guid] = &[IID_IPROGRESS, IID_IARCHIVE_UPDATE_CALLBACK];

    fn vtable() -> *const c_void {
        &UPDATE_CALLBACK_VTABLE as *const _ as *const c_void
    }
}

unsafe extern "system" fn update_progress(_pointer: *mut c_void, _total: u64) -> HResult {
    S_OK
}

unsafe extern "system" fn update_completed(
    _pointer: *mut c_void,
    _completed: *const u64,
) -> HResult {
    S_OK
}

unsafe extern "system" fn update_get_item_info(
    pointer: *mut c_void,
    index: u32,
    new_data: *mut i32,
    new_properties: *mut i32,
    index_in_archive: *mut u32,
) -> HResult {
    unsafe {
        let callback = &mut ComObject::<UpdateCallback>::from_raw(pointer).inner;
        if index as usize >= callback.entries.len() {
            return E_INVALIDARG;
        }
        if !new_data.is_null() {
            *new_data = 1;
        }
        if !new_properties.is_null() {
            *new_properties = 1;
        }
        if !index_in_archive.is_null() {
            *index_in_archive = u32::MAX;
        }
        S_OK
    }
}

unsafe extern "system" fn update_get_property(
    pointer: *mut c_void,
    index: u32,
    property_id: u32,
    output: *mut PropVariant,
) -> HResult {
    unsafe {
        if output.is_null() {
            return E_INVALIDARG;
        }
        *output = PropVariant::default();
        let callback = &mut ComObject::<UpdateCallback>::from_raw(pointer).inner;
        let Some(entry) = callback.entries.get(index as usize) else {
            return E_INVALIDARG;
        };
        *output = match property_id {
            KPID_PATH => PropVariant::with_bstr(&entry.name),
            KPID_IS_DIR | KPID_IS_ANTI => PropVariant::with_bool(false),
            KPID_SIZE => PropVariant::with_u64(entry.size),
            KPID_ATTRIB => PropVariant::with_u32(0x20),
            KPID_MTIME => entry
                .modified
                .map(PropVariant::with_filetime)
                .unwrap_or_default(),
            _ => PropVariant::default(),
        };
        S_OK
    }
}

unsafe extern "system" fn update_get_stream(
    pointer: *mut c_void,
    index: u32,
    output: *mut *mut c_void,
) -> HResult {
    unsafe {
        if output.is_null() {
            return E_INVALIDARG;
        }
        *output = null_mut();
        let callback = &mut ComObject::<UpdateCallback>::from_raw(pointer).inner;
        let Some(entry) = callback.entries.get(index as usize) else {
            return E_INVALIDARG;
        };
        match File::open(&entry.path) {
            Ok(file) => {
                let stream = ComPtr::new(FileInStream {
                    file: Mutex::new(file),
                });
                *output = stream.into_raw();
                S_OK
            }
            Err(error) => {
                if let Ok(mut errors) = callback.errors.lock() {
                    errors.push(format!(
                        "failed to read export staging file {}: {error}",
                        entry.path.display()
                    ));
                }
                E_FAIL
            }
        }
    }
}

unsafe extern "system" fn update_set_operation_result(
    pointer: *mut c_void,
    result: i32,
) -> HResult {
    unsafe {
        if result != 0 {
            let callback = &mut ComObject::<UpdateCallback>::from_raw(pointer).inner;
            if let Ok(mut errors) = callback.errors.lock() {
                errors.push(format!("7z.dll failed to write entry (code {result})"));
            }
        }
        S_OK
    }
}

#[repr(C)]
struct OutArchiveVtbl {
    unknown: UnknownVtbl,
    update_items: unsafe extern "system" fn(*mut c_void, *mut c_void, u32, *mut c_void) -> HResult,
    get_file_time_type: unsafe extern "system" fn(*mut c_void, *mut u32) -> HResult,
}

#[repr(C)]
struct SetPropertiesVtbl {
    unknown: UnknownVtbl,
    set_properties: unsafe extern "system" fn(
        *mut c_void,
        *const *const u16,
        *const PropVariant,
        u32,
    ) -> HResult,
}

struct OutArchive {
    pointer: ComPtr,
}

impl OutArchive {
    unsafe fn vtable(&self) -> &OutArchiveVtbl {
        unsafe { &**(self.pointer.raw() as *const *const OutArchiveVtbl) }
    }

    fn update_items(&self, output_stream: &ComPtr, item_count: u32, callback: &ComPtr) -> HResult {
        unsafe {
            (self.vtable().update_items)(
                self.pointer.raw(),
                output_stream.raw(),
                item_count,
                callback.raw(),
            )
        }
    }

    /// 通过 ISetProperties 设置 ZIP 的压缩方法（0 = Store，8 = Deflate），
    /// 并强制以 UTF-8 存储文件名，确保跨平台工具都能正确读取中文名。
    fn set_zip_properties(&self, method: u32) -> Result<(), String> {
        unsafe {
            let unknown = &**(self.pointer.raw() as *const *const UnknownVtbl);
            let mut properties_pointer = null_mut();
            let result = (unknown.query_interface)(
                self.pointer.raw(),
                &IID_ISET_PROPERTIES,
                &mut properties_pointer,
            );
            if result != S_OK || properties_pointer.is_null() {
                return Err(format!(
                    "EXPORT_PACK_FAILED:ZIP handler does not support setting compression properties (0x{:08X})",
                    result as u32
                ));
            }
            let properties = ComPtr(properties_pointer);
            let vtable = &**(properties.raw() as *const *const SetPropertiesVtbl);
            let method_name = [b'm' as u16, 0];
            let utf8_name = [b'c' as u16, b'u' as u16, 0];
            let names = [method_name.as_ptr(), utf8_name.as_ptr()];
            let values = [PropVariant::with_u32(method), PropVariant::with_bstr("on")];
            let result =
                (vtable.set_properties)(properties.raw(), names.as_ptr(), values.as_ptr(), 2);
            if result == S_OK {
                Ok(())
            } else {
                Err(format!(
                    "EXPORT_PACK_FAILED:failed to set ZIP compression method or UTF-8 file names (0x{:08X})",
                    result as u32
                ))
            }
        }
    }
}

pub struct PackEntry {
    pub path: PathBuf,
    pub name: String,
}

fn system_time_to_filetime(time: SystemTime) -> u64 {
    const WINDOWS_EPOCH_OFFSET_SECONDS: u64 = 11_644_473_600;
    time.duration_since(UNIX_EPOCH)
        .map(|duration| {
            WINDOWS_EPOCH_OFFSET_SECONDS
                .saturating_mul(10_000_000)
                .saturating_add(duration.as_secs().saturating_mul(10_000_000))
                .saturating_add(u64::from(duration.subsec_nanos()) / 100)
        })
        .unwrap_or(0)
}

/// 使用 7z.dll 的 ZIP 写出处理器把暂存文件打包到目标路径。
/// `method` 为 `Some(0)` 时全部直接存储，`Some(8)` 时使用 Deflate。
pub fn pack_zip(
    entries: &[PackEntry],
    destination: &Path,
    method: Option<u32>,
) -> Result<(), String> {
    if entries.is_empty() {
        return Err("EXPORT_PACK_FAILED:no images to pack".to_string());
    }
    if let Some(value) = method {
        if value != 0 && value != 8 {
            return Err("EXPORT_PACK_FAILED:unsupported zip compression method".to_string());
        }
    }
    let engine = engine()?;
    let format = engine
        .formats
        .iter()
        .find(|format| format.name.eq_ignore_ascii_case("zip"))
        .ok_or_else(|| "EXPORT_PACK_FAILED:7z.dll does not provide a ZIP writer".to_string())?;

    let mut items = Vec::with_capacity(entries.len());
    for entry in entries {
        if entry.name.trim().is_empty() {
            return Err("EXPORT_PACK_FAILED:archive entry is missing a file name".to_string());
        }
        let metadata = std::fs::metadata(&entry.path).map_err(|error| {
            format!(
                "EXPORT_PACK_FAILED:failed to read export staging file {}: {error}",
                entry.path.display()
            )
        })?;
        if !metadata.is_file() {
            return Err(format!(
                "EXPORT_PACK_FAILED:export staging entry is not a file: {}",
                entry.path.display()
            ));
        }
        items.push(UpdateItem {
            path: entry.path.clone(),
            name: entry.name.clone(),
            size: metadata.len(),
            modified: metadata.modified().ok().map(system_time_to_filetime),
        });
    }

    let output_file = File::create(destination).map_err(|error| {
        format!(
            "EXPORT_PACK_FAILED:failed to create target archive {}: {error}",
            destination.display()
        )
    })?;
    let output_stream = ComPtr::new(FileOutStream {
        file: Mutex::new(output_file),
    });
    let mut raw_archive = null_mut();
    let result =
        unsafe { (engine.create_object)(&format.class_id, &IID_IOUT_ARCHIVE, &mut raw_archive) };
    if result != S_OK || raw_archive.is_null() {
        return Err(format!(
            "EXPORT_PACK_FAILED:failed to create ZIP writer (0x{:08X})",
            result as u32
        ));
    }
    let archive = OutArchive {
        pointer: ComPtr(raw_archive),
    };
    if let Some(method) = method {
        archive.set_zip_properties(method)?;
    }

    let callback = ComPtr::new(UpdateCallback {
        entries: items,
        errors: Mutex::new(Vec::new()),
    });
    let result = archive.update_items(&output_stream, entries.len() as u32, &callback);
    let errors = unsafe {
        match ComObject::<UpdateCallback>::from_raw(callback.raw())
            .inner
            .errors
            .lock()
        {
            Ok(errors) => errors.clone(),
            Err(_) => vec!["pack callback state is unavailable".to_string()],
        }
    };
    drop(output_stream);
    if result != S_OK || !errors.is_empty() {
        let detail = if errors.is_empty() {
            format!("7z.dll returned 0x{:08X}", result as u32)
        } else {
            errors.join("; ")
        };
        return Err(format!("EXPORT_PACK_FAILED:{detail}"));
    }
    Ok(())
}

// ---------------------------------------------------------------- engine

type CreateObjectFn =
    unsafe extern "system" fn(*const Guid, *const Guid, *mut *mut c_void) -> HResult;
type GetNumberOfFormatsFn = unsafe extern "system" fn(*mut u32) -> HResult;
type GetHandlerProperty2Fn = unsafe extern "system" fn(u32, u32, *mut PropVariant) -> HResult;

struct ArchiveFormat {
    name: String,
    class_id: Guid,
    extensions: Vec<String>,
}

struct SevenZip {
    _library: Library,
    create_object: CreateObjectFn,
    formats: Vec<ArchiveFormat>,
}

unsafe impl Send for SevenZip {}
unsafe impl Sync for SevenZip {}

static ENGINE: OnceLock<Result<SevenZip, String>> = OnceLock::new();

fn seven_zip_dll_candidates() -> Vec<PathBuf> {
    let mut candidates = Vec::new();
    if let Ok(executable) = std::env::current_exe() {
        if let Some(directory) = executable.parent() {
            candidates.push(directory.join("7z.dll"));
        }
    }
    if let Ok(configured) = std::env::var("IOT_7Z_DLL") {
        if !configured.trim().is_empty() {
            candidates.push(PathBuf::from(configured));
        }
    }
    #[cfg(debug_assertions)]
    candidates.push(
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("resources")
            .join("7zip")
            .join("7z.dll"),
    );
    candidates
}

fn read_handler_property(
    get_handler_property: GetHandlerProperty2Fn,
    format_index: u32,
    property_id: u32,
) -> PropVariant {
    let mut value = PropVariant::default();
    let result = unsafe { get_handler_property(format_index, property_id, &mut value) };
    if result == S_OK {
        value
    } else {
        value.clear();
        PropVariant::default()
    }
}

fn load_engine() -> Result<SevenZip, String> {
    let candidates = seven_zip_dll_candidates();
    let mut last_error = String::from("7z.dll was not found");
    let mut loaded: Option<(Library, PathBuf)> = None;
    for candidate in &candidates {
        if !candidate.is_file() {
            continue;
        }
        match unsafe { Library::new(candidate) } {
            Ok(library) => {
                loaded = Some((library, candidate.clone()));
                break;
            }
            Err(error) => {
                last_error = format!("{}: {error}", candidate.display());
            }
        }
    }
    let Some((library, _path)) = loaded else {
        return Err(format!("ARCHIVE_ENGINE_MISSING:{last_error}"));
    };

    let create_object = unsafe {
        *library
            .get::<CreateObjectFn>(b"CreateObject\0")
            .map_err(|error| format!("ARCHIVE_ENGINE_FAILED:CreateObject: {error}"))?
    };
    let get_number_of_formats = unsafe {
        *library
            .get::<GetNumberOfFormatsFn>(b"GetNumberOfFormats\0")
            .map_err(|error| format!("ARCHIVE_ENGINE_FAILED:GetNumberOfFormats: {error}"))?
    };
    let get_handler_property = unsafe {
        *library
            .get::<GetHandlerProperty2Fn>(b"GetHandlerProperty2\0")
            .map_err(|error| format!("ARCHIVE_ENGINE_FAILED:GetHandlerProperty2: {error}"))?
    };

    let mut format_count = 0u32;
    let result = unsafe { get_number_of_formats(&mut format_count) };
    if result != S_OK || format_count == 0 {
        return Err(format!(
            "ARCHIVE_ENGINE_FAILED:no formats returned (HRESULT 0x{:08X})",
            result as u32
        ));
    }

    let mut formats = Vec::with_capacity(format_count as usize);
    for index in 0..format_count {
        let name = read_handler_property(get_handler_property, index, K_NAME).string_value();
        let class_id =
            read_handler_property(get_handler_property, index, K_CLASS_ID).class_id_value();
        let extensions = read_handler_property(get_handler_property, index, K_EXTENSION)
            .string_value()
            .split_whitespace()
            .map(|extension| extension.to_ascii_lowercase())
            .collect();
        if let Some(class_id) = class_id {
            formats.push(ArchiveFormat {
                name,
                class_id,
                extensions,
            });
        }
    }
    if formats.is_empty() {
        return Err("ARCHIVE_ENGINE_FAILED:no archive formats available".to_string());
    }

    Ok(SevenZip {
        _library: library,
        create_object,
        formats,
    })
}

fn engine() -> Result<&'static SevenZip, String> {
    ENGINE
        .get_or_init(load_engine)
        .as_ref()
        .map_err(|error| error.clone())
}

struct OpenedArchive {
    archive: InArchive,
    _stream: ComPtr,
    _open_callback: ComPtr,
    _format_name: String,
}

fn open_archive(engine: &SevenZip, archive_path: &Path) -> Result<OpenedArchive, String> {
    let archive_name = archive_path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("archive")
        .to_string();
    let extension = archive_path
        .extension()
        .and_then(|extension| extension.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let mut order: Vec<usize> = (0..engine.formats.len()).collect();
    if !extension.is_empty() {
        order.sort_by_key(|index| {
            !engine.formats[*index]
                .extensions
                .iter()
                .any(|candidate| candidate == &extension)
        });
    }

    for format_index in order {
        let format = &engine.formats[format_index];
        let mut raw_archive = null_mut();
        let result =
            unsafe { (engine.create_object)(&format.class_id, &IID_IIN_ARCHIVE, &mut raw_archive) };
        if result != S_OK || raw_archive.is_null() {
            continue;
        }
        let file = match File::open(archive_path) {
            Ok(file) => file,
            Err(error) => {
                return Err(format!("ARCHIVE_FILE_OPEN_FAILED:{archive_name}: {error}"));
            }
        };
        let stream = ComPtr::new(FileInStream {
            file: Mutex::new(file),
        });
        let open_callback = ComPtr::new(OpenCallback);
        let mut archive = InArchive::new(ComPtr(raw_archive));
        if archive.open(&stream, &open_callback) == S_OK {
            return Ok(OpenedArchive {
                archive,
                _stream: stream,
                _open_callback: open_callback,
                _format_name: format.name.clone(),
            });
        }
    }

    Err(format!("ARCHIVE_OPEN_FAILED:{archive_name}"))
}

pub struct ExtractedArchiveImage {
    pub display_name: String,
    pub path: PathBuf,
}

struct SelectedItem {
    index: u32,
    display_name: String,
    path: PathBuf,
}

/// 使用 7z.dll 打开归档，只提取受支持的图片条目到 `destination`。
pub fn extract_images(
    archive_path: &Path,
    destination: &Path,
) -> Result<Vec<ExtractedArchiveImage>, String> {
    let engine = engine()?;
    let archive_name = archive_path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("archive")
        .to_string();
    let opened = open_archive(engine, archive_path)?;
    std::fs::create_dir_all(destination).map_err(|error| {
        format!(
            "ARCHIVE_CACHE_FAILED:create {}: {error}",
            destination.display()
        )
    })?;

    let mut selected: Vec<SelectedItem> = Vec::new();
    for index in 0..opened.archive.item_count() {
        if opened.archive.property_bool(index, KPID_IS_DIR) {
            continue;
        }
        let raw_name = opened.archive.property_string(index, KPID_PATH);
        if raw_name.is_empty() {
            continue;
        }
        let display_name = super::files::sanitize_file_name(&raw_name);
        if !super::files::is_supported_image_name(&display_name) {
            continue;
        }
        if opened.archive.property_bool(index, KPID_ENCRYPTED) {
            return Err(format!("ARCHIVE_ENCRYPTED:{archive_name}"));
        }
        let path = destination.join(format!("{:05}-{display_name}", selected.len() + 1));
        selected.push(SelectedItem {
            index,
            display_name,
            path,
        });
    }

    if selected.is_empty() {
        return Ok(Vec::new());
    }

    let mut paths = HashMap::with_capacity(selected.len());
    let mut indices = Vec::with_capacity(selected.len());
    for item in &selected {
        paths.insert(item.index, item.path.clone());
        indices.push(item.index);
    }
    let callback = ComPtr::new(ExtractCallback {
        state: Mutex::new(ExtractState {
            paths,
            current: None,
            errors: Vec::new(),
        }),
    });
    let callback_pointer = callback.raw();
    let result = opened.archive.extract(&indices, &callback);
    let errors = unsafe {
        match ComObject::<ExtractCallback>::from_raw(callback_pointer)
            .inner
            .state
            .lock()
        {
            Ok(state) => state.errors.clone(),
            Err(_) => vec!["extraction callback state is unavailable".to_string()],
        }
    };
    if result != S_OK || !errors.is_empty() {
        let detail = if errors.is_empty() {
            format!("7z.dll returned 0x{:08X}", result as u32)
        } else {
            errors.join("; ")
        };
        return Err(format!("ARCHIVE_EXTRACT_FAILED:{archive_name}: {detail}"));
    }

    let mut images = Vec::with_capacity(selected.len());
    for item in selected {
        let metadata = std::fs::metadata(&item.path)
            .map_err(|error| format!("ARCHIVE_EXTRACT_FAILED:{}: {error}", item.path.display()))?;
        if !metadata.is_file() || metadata.len() == 0 {
            return Err(format!(
                "ARCHIVE_EXTRACT_FAILED:{}: output file is missing or empty",
                item.display_name
            ));
        }
        images.push(ExtractedArchiveImage {
            display_name: item.display_name,
            path: item.path,
        });
    }
    Ok(images)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_directory(label: &str) -> PathBuf {
        let path = std::env::temp_dir().join(format!(
            "image-obfuscation-tool-sevenzip-{label}-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        std::fs::create_dir_all(&path).expect("create sevenzip test directory");
        path
    }

    #[test]
    fn official_engine_exposes_common_archive_handlers() {
        let engine = engine().expect("load bundled 7z.dll");
        let names: Vec<String> = engine
            .formats
            .iter()
            .map(|format| format.name.to_ascii_lowercase())
            .collect();
        for expected in ["zip", "7z", "rar", "rar5", "tar", "cab", "iso"] {
            assert!(
                names.iter().any(|name| name == expected),
                "7z.dll 缺少 {expected} 归档处理器；已加载：{names:?}"
            );
        }
    }

    #[test]
    fn zip_writer_round_trips_stored_and_deflated_unicode_entries() {
        let root = test_directory("zip-writer");
        let mut first_bytes = vec![b'a'; 8192];
        first_bytes[..8].copy_from_slice(b"\x89PNG\r\n\x1a\n");
        let mut second_bytes = vec![b'b'; 8192];
        second_bytes[..8].copy_from_slice(b"\x89PNG\r\n\x1a\n");
        let first = root.join("first.bin");
        let second = root.join("second.bin");
        std::fs::write(&first, &first_bytes).expect("write first source");
        std::fs::write(&second, &second_bytes).expect("write second source");
        let entries = vec![
            PackEntry {
                path: first,
                name: "混淆结果.png".to_string(),
            },
            PackEntry {
                path: second,
                name: "second image.png".to_string(),
            },
        ];

        for (label, method) in [("store", Some(0)), ("deflate", Some(8))] {
            let archive = root.join(format!("packed-{label}.zip"));
            pack_zip(&entries, &archive, method).expect("pack ZIP with 7z.dll");
            assert!(archive.is_file());
            let mut parsed =
                zip::ZipArchive::new(File::open(&archive).expect("open ZIP for method check"))
                    .expect("parse ZIP for method check");
            let expected_method = if label == "store" {
                zip::CompressionMethod::Stored
            } else {
                zip::CompressionMethod::Deflated
            };
            assert_eq!(
                parsed
                    .by_name("混淆结果.png")
                    .expect("find ZIP entry for method check")
                    .compression(),
                expected_method,
                "7z.dll 未按请求设置 ZIP 压缩方法：{label}"
            );
            let archive_bytes = std::fs::read(&archive).expect("read packed ZIP bytes");
            let chinese_name = "混淆结果.png".as_bytes();
            let mut found_utf8_entry = false;
            for index in 0..archive_bytes.len().saturating_sub(46) {
                if &archive_bytes[index..index + 4] != b"PK\x01\x02" {
                    continue;
                }
                let flags =
                    u16::from_le_bytes([archive_bytes[index + 8], archive_bytes[index + 9]]);
                let name_length =
                    u16::from_le_bytes([archive_bytes[index + 28], archive_bytes[index + 29]])
                        as usize;
                let name_start = index + 46;
                if archive_bytes.get(name_start..name_start + name_length) == Some(chinese_name) {
                    assert_ne!(
                        flags & 0x0800,
                        0,
                        "ZIP 条目必须设置 UTF-8 文件名标志：{label}"
                    );
                    found_utf8_entry = true;
                    break;
                }
            }
            assert!(
                found_utf8_entry,
                "ZIP 中央目录应直接保存 UTF-8 中文文件名：{label}"
            );
            let destination = root.join(format!("extracted-{label}"));
            let images = extract_images(&archive, &destination).expect("extract packed ZIP");
            assert_eq!(images.len(), 2);
            assert_eq!(images[0].display_name, "混淆结果.png");
            assert_eq!(images[1].display_name, "second image.png");
            assert_eq!(
                std::fs::read(&images[0].path).expect("read first packed entry"),
                first_bytes
            );
            assert_eq!(
                std::fs::read(&images[1].path).expect("read second packed entry"),
                second_bytes
            );
            let _ = std::fs::remove_dir_all(destination);
        }
        let _ = std::fs::remove_dir_all(root);
    }
}
