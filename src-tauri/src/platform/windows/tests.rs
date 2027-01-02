//! Windows 端会话、导出、web 协议与 7-Zip 引擎集成测试。

use std::collections::BTreeMap;
use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};

use tauri::http;

use super::commands::{parse_color_ref, validate_external_url};
use super::files::{now_millis, sanitize_file_name, unique_save_path};
use super::session::{DerivedKind, ImageSource, SessionState, CONFIG_FILE_NAME};
use super::web::{resolve_web_root_for_executable, serve_web_request, validate_web_root};

fn temp_dir(label: &str) -> PathBuf {
    let path = std::env::temp_dir().join(format!(
        "image-obfuscation-tool-test-{label}-{}-{}",
        std::process::id(),
        now_millis()
    ));
    fs::create_dir_all(&path).expect("create test directory");
    path
}

#[test]
fn external_links_allow_only_http_and_https() {
    assert_eq!(
        validate_external_url("https://github.com/cnpxs1/Image-obfuscation-tool")
            .expect("https link")
            .scheme(),
        "https"
    );
    assert_eq!(
        validate_external_url("http://example.com/license")
            .expect("http link")
            .scheme(),
        "http"
    );
    for invalid in [
        "javascript:alert(1)",
        "file:///C:/Windows/win.ini",
        "not a url",
    ] {
        let error = validate_external_url(invalid).expect_err(invalid);
        assert!(
            error == "OPEN_EXTERNAL_UNSUPPORTED:"
                || error.starts_with("OPEN_EXTERNAL_INVALID_URL:"),
            "{invalid}: {error}"
        );
        assert!(
            !error
                .chars()
                .any(|character| ('\u{4e00}'..='\u{9fff}').contains(&character)),
            "external URL errors must not embed localized text: {error}"
        );
    }
}

#[test]
fn titlebar_colors_parse_as_colorref() {
    assert_eq!(parse_color_ref("#FF8000").expect("parse color"), 0x0080ff);
    assert_eq!(parse_color_ref("#151a21").expect("parse color"), 0x211a15);
    assert!(parse_color_ref("#fff").is_err());
    assert!(parse_color_ref("white").is_err());
}

fn owned_image_path(session: &SessionState, image_id: &str) -> PathBuf {
    let inner = session.lock().expect("lock session");
    match &inner.images.get(image_id).expect("image record").source {
        ImageSource::Owned(path) => path.clone(),
        ImageSource::External(_) => panic!("expected owned archive image"),
    }
}

#[test]
fn original_reference_reads_latest_file_without_copying() {
    let root = temp_dir("original");
    let source = root.join("source.png");
    fs::write(&source, b"\x89PNG\r\n\x1a\nfirst").expect("write source");
    let session = SessionState::with_root(root.join("session"));
    fs::create_dir_all(&session.root).expect("create session directory");

    let entries = session
        .inspect_paths(&[source.to_string_lossy().into_owned()])
        .expect("inspect source");
    assert_eq!(entries.len(), 1);
    assert_eq!(entries[0].kind, "image");
    assert_eq!(entries[0].mime, "image/png");
    let image_id = entries[0].image_id.clone();
    assert!(entries[0].token.is_empty());
    let first_stamp = session
        .original_stamp(&image_id)
        .expect("first original stamp");

    // 原图没有被复制进会话目录，修改原文件后读取到的是新内容。
    fs::write(&source, b"\x89PNG\r\n\x1a\nsecond").expect("replace source");
    let second_stamp = session
        .original_stamp(&image_id)
        .expect("updated original stamp");
    assert_ne!(first_stamp, second_stamp);
    assert_eq!(
        session.read_original(&image_id).expect("read original"),
        b"\x89PNG\r\n\x1a\nsecond"
    );
    assert!(!session.root.join("source.png.bin").exists());

    fs::remove_file(&source).expect("remove source");
    assert!(session
        .read_original(&image_id)
        .expect_err("missing source should fail")
        .starts_with("SOURCE_UNAVAILABLE:"));
    assert!(session.original_stamp(&image_id).is_none());
    session.cleanup();
    let _ = fs::remove_dir_all(root);
}

#[test]
fn image_derived_files_and_delete_lifecycle_are_owned_by_rust() {
    let root = temp_dir("derived");
    let session = SessionState::with_root(root.join("session"));
    fs::create_dir_all(&session.root).expect("create session directory");
    let source = root.join("source.png");
    fs::write(&source, b"\x89PNG\r\n\x1a\noriginal").expect("write source");
    let entries = session
        .inspect_paths(&[source.to_string_lossy().into_owned()])
        .expect("inspect source");
    let image_id = entries[0].image_id.clone();
    session
        .write_image_derived(&image_id, DerivedKind::Current, b"png-bytes")
        .expect("write current");
    session
        .write_image_derived(&image_id, DerivedKind::Thumb, b"thumb")
        .expect("write thumb");
    assert_eq!(
        session
            .read_image_derived(&image_id, DerivedKind::Current)
            .expect("read current")
            .expect("current exists"),
        b"png-bytes"
    );
    let usage = session.session_usage().expect("usage");
    assert_eq!(usage.bytes, 14);
    assert_eq!(usage.files, 2);

    // 单独删除 current_ 只移除当前版本，后续读取仍可回退原图。
    session
        .delete_image_derived(&image_id, DerivedKind::Current)
        .expect("delete current");
    assert!(session
        .read_image_derived(&image_id, DerivedKind::Current)
        .expect("read deleted current")
        .is_none());
    assert_eq!(
        session.read_original(&image_id).expect("read source"),
        b"\x89PNG\r\n\x1a\noriginal"
    );

    // 删除图片会清掉图片记录与全部派生文件，但绝不会删除用户原文件。
    session.delete_image(&image_id).expect("delete image");
    assert!(source.exists());
    assert!(session
        .read_original(&image_id)
        .expect_err("deleted image record must fail")
        .starts_with("ORIGINAL_MISSING:"));
    assert_eq!(
        session.session_usage().expect("usage after delete").files,
        0
    );

    // 重新登记并写入派生文件后，清空会话应删除所有缓存文件。
    let entries = session
        .inspect_paths(&[source.to_string_lossy().into_owned()])
        .expect("inspect source again");
    session
        .write_image_derived(&entries[0].image_id, DerivedKind::Current, b"cache")
        .expect("write current again");
    session.clear_session().expect("clear session");
    assert!(session
        .read_image_derived(&entries[0].image_id, DerivedKind::Current)
        .expect("read missing current")
        .is_none());
    assert_eq!(session.session_usage().expect("usage after clear").files, 0);
    assert!(source.exists());
    let _ = fs::remove_dir_all(root);
}

#[test]
fn file_names_cannot_escape_export_folder() {
    assert_eq!(sanitize_file_name("../../evil?.png"), "evil_.png");
    assert_eq!(sanitize_file_name("..\\..\\evil?.png"), "evil_.png");
    assert_eq!(sanitize_file_name("   ..."), "output");
}

#[test]
fn export_does_not_overwrite_batch_files() {
    let root = temp_dir("export");
    fs::write(root.join("demo.png"), b"existing").expect("write existing");
    assert_eq!(
        unique_save_path(&root, "demo.png"),
        root.join("demo (1).png")
    );
    let _ = fs::remove_dir_all(root);
}

#[test]
fn config_json_round_trips_beside_local_cache_directory() {
    let root = temp_dir("config");
    let session_root = root.join("session");
    let cache_base = root.join("portable").join(".cache");
    fs::create_dir_all(&session_root).expect("create session directory");
    fs::create_dir_all(&cache_base).expect("create cache directory");
    let session = SessionState::with_roots(session_root, cache_base);
    assert_eq!(
        session.config_path,
        root.join("portable").join(CONFIG_FILE_NAME)
    );

    let mut config = BTreeMap::new();
    config.insert("ui-theme".to_string(), "dark".to_string());
    config.insert(
        "i18n.custom".to_string(),
        "[{\"id\":\"demo\",\"name\":\"演示\"}]".to_string(),
    );
    session
        .save_config(config.clone())
        .expect("save config JSON");
    assert_eq!(session.read_config(), config);
    let text = fs::read_to_string(&session.config_path).expect("read config JSON");
    assert!(text.contains("\"ui-theme\": \"dark\""));
    assert!(text.ends_with('\n'));

    let mut updated = config;
    updated.insert("imageQuality".to_string(), "88".to_string());
    session
        .save_config(updated.clone())
        .expect("replace config JSON");
    assert_eq!(session.read_config(), updated);

    fs::write(&session.config_path, b"{invalid").expect("write invalid config");
    assert!(session.read_config().is_empty());
    let _ = fs::remove_dir_all(root);
}

#[test]
fn batch_export_writes_only_selected_folder_targets() {
    let root = temp_dir("batch-export");
    let output = root.join("output");
    fs::create_dir_all(&output).expect("create output folder");
    let session = SessionState::with_root(root.join("session"));
    fs::create_dir_all(&session.root).expect("create session directory");
    let folder_token = session
        .create_folder_target(output.clone())
        .expect("register output folder");
    let first = session
        .prepare_save_in_folder(&folder_token, "../../混淆结果?.png")
        .expect("prepare first target");
    assert_eq!(first.name, "混淆结果_.png");
    session
        .write_save_target(&first.token, b"first-image")
        .expect("write first target");

    let second = session
        .prepare_save_in_folder(&folder_token, "混淆结果_.png")
        .expect("prepare second target");
    assert_eq!(second.name, "混淆结果_ (1).png");
    session
        .write_save_target(&second.token, b"second-image")
        .expect("write second target");

    assert_eq!(
        fs::read(output.join("混淆结果_.png")).expect("read first output"),
        b"first-image"
    );
    assert_eq!(
        fs::read(output.join("混淆结果_ (1).png")).expect("read second output"),
        b"second-image"
    );
    assert!(!root.join("混淆结果_.png").exists());
    session
        .release_folder(&folder_token)
        .expect("release folder");
    let _ = fs::remove_dir_all(root);
}

fn create_test_web(root: &Path) -> PathBuf {
    let web = root.join("web");
    fs::create_dir_all(web.join("js").join("platform").join("windows"))
        .expect("create web directories");
    fs::write(
        web.join("index.html"),
        b"<!doctype html><div id=\"app\"></div>",
    )
    .expect("write web index");
    fs::write(web.join("js").join("app.js"), b"console.log('app');").expect("write app.js");
    fs::write(
        web.join("js")
            .join("platform")
            .join("windows")
            .join("bridge.js"),
        b"console.log('bridge');",
    )
    .expect("write bridge.js");
    web
}

#[test]
fn web_root_must_exist_next_to_executable() {
    let root = temp_dir("web-root");
    let portable = root.join("portable");
    fs::create_dir_all(&portable).expect("create portable directory");
    let executable = portable.join("Image Obfuscation Tool.exe");
    fs::write(&executable, b"test executable").expect("write placeholder executable");
    let web = create_test_web(&portable);

    assert_eq!(
        resolve_web_root_for_executable(&executable).expect("resolve sibling web root"),
        fs::canonicalize(&web).expect("canonical web root")
    );

    fs::remove_file(web.join("index.html")).expect("remove required index");
    let error = resolve_web_root_for_executable(&executable).expect_err("missing index must fail");
    assert!(error.contains("web"));
    assert!(error.contains("index.html"));
    assert!(
        error.contains("不使用内嵌回退") || error.contains("embedded fallback"),
        "unexpected web root error: {error}"
    );
    let _ = fs::remove_dir_all(root);
}

#[test]
fn web_protocol_serves_only_files_inside_web_root() {
    let root = temp_dir("web-serve");
    let web = create_test_web(&root);
    fs::write(root.join("secret.txt"), b"outside web root").expect("write outside file");
    let canonical = validate_web_root(&web).expect("validate web root");

    let get = |path: &str| {
        http::Request::builder()
            .method(http::Method::GET)
            .uri(format!("http://iotweb.localhost{path}"))
            .body(Vec::new())
            .expect("build request")
    };

    let index = serve_web_request(&canonical, &get("/"));
    assert_eq!(index.status(), http::StatusCode::OK);
    assert_eq!(
        index.headers().get(http::header::CONTENT_TYPE).unwrap(),
        "text/html; charset=utf-8"
    );
    assert!(index.body().starts_with(b"<!doctype html>"));

    let script = serve_web_request(&canonical, &get("/js/platform/windows/bridge.js"));
    assert_eq!(script.status(), http::StatusCode::OK);
    assert_eq!(
        script.headers().get(http::header::CONTENT_TYPE).unwrap(),
        "text/javascript; charset=utf-8"
    );

    let traversal = serve_web_request(&canonical, &get("/%2e%2e/secret.txt"));
    assert_eq!(traversal.status(), http::StatusCode::FORBIDDEN);
    assert!(!String::from_utf8_lossy(traversal.body()).contains("outside web root"));

    let missing = serve_web_request(&canonical, &get("/missing.js"));
    assert_eq!(missing.status(), http::StatusCode::NOT_FOUND);

    let post = serve_web_request(
        &canonical,
        &http::Request::builder()
            .method(http::Method::POST)
            .uri("http://iotweb.localhost/")
            .body(Vec::new())
            .expect("build request"),
    );
    assert_eq!(post.status(), http::StatusCode::METHOD_NOT_ALLOWED);

    let head = serve_web_request(
        &canonical,
        &http::Request::builder()
            .method(http::Method::HEAD)
            .uri("http://iotweb.localhost/index.html")
            .body(Vec::new())
            .expect("build request"),
    );
    assert_eq!(head.status(), http::StatusCode::OK);
    assert!(head.body().is_empty());
    let _ = fs::remove_dir_all(root);
}

#[test]
fn zip_images_extract_to_executable_dot_cache_and_cleanup_on_delete() {
    let root = temp_dir("zip-cache");
    let portable = root.join("portable");
    fs::create_dir_all(&portable).expect("create portable directory");
    fs::write(portable.join("Image Obfuscation Tool.exe"), b"placeholder")
        .expect("write placeholder executable");
    let archive_path = root.join("images.zip");
    {
        let archive_file = File::create(&archive_path).expect("create zip archive");
        let mut writer = zip::ZipWriter::new(archive_file);
        let options = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Deflated);
        writer
            .start_file("nested/first.png", options)
            .expect("start png entry");
        writer
            .write_all(b"\x89PNG\r\n\x1a\nfirst")
            .expect("write png entry");
        writer
            .start_file("../../escape.jpg", options)
            .expect("start traversal-named entry");
        writer
            .write_all(b"\xff\xd8\xff\xe0second")
            .expect("write jpeg entry");
        writer
            .start_file("notes.txt", options)
            .expect("start non-image entry");
        writer
            .write_all(b"not an image")
            .expect("write non-image entry");
        writer.finish().expect("finish zip archive");
    }

    let session_root = root.join("session");
    fs::create_dir_all(&session_root).expect("create session directory");
    let session = SessionState::with_roots(session_root, portable.join(".cache"));
    let inspected = session
        .inspect_paths(&[archive_path.to_string_lossy().into_owned()])
        .expect("inspect archive");
    assert_eq!(inspected.len(), 1);
    assert_eq!(inspected[0].kind, "archive");

    let extracted = session
        .extract_archive(&inspected[0].token)
        .expect("extract archive");
    assert_eq!(extracted.len(), 2);
    assert!(extracted.iter().all(|entry| entry.kind == "image"));
    assert!(extracted.iter().all(|entry| !entry.image_id.is_empty()));
    assert_eq!(extracted[0].name, "first.png");
    assert_eq!(extracted[1].name, "escape.jpg");
    assert!(!root.join("escape.jpg").exists());
    assert!(archive_path.exists());
    {
        let inner = session.lock().expect("lock session");
        assert!(inner.pending_archives.is_empty());
    }

    let first_path = owned_image_path(&session, &extracted[0].image_id);
    let second_path = owned_image_path(&session, &extracted[1].image_id);
    let cache_root = portable.join(".cache");
    assert!(first_path.starts_with(&cache_root));
    assert!(second_path.starts_with(&cache_root));
    assert!(first_path.exists());
    assert!(second_path.exists());

    session
        .delete_image(&extracted[0].image_id)
        .expect("delete extracted image");
    assert!(!first_path.exists());
    assert!(second_path.exists());
    assert_eq!(
        session
            .read_original(&extracted[1].image_id)
            .expect("read remaining archive image"),
        b"\xff\xd8\xff\xe0second"
    );

    session.cleanup();
    assert!(!session.zip_cache_root.exists());
    assert!(!cache_root.exists());
    let _ = fs::remove_dir_all(root);
}

#[test]
fn sevenzip_engine_extracts_7z_images_into_dot_cache_and_cleans_up() {
    let root = temp_dir("7z-cache");
    let portable = root.join("portable");
    fs::create_dir_all(&portable).expect("create portable directory");
    let session_root = root.join("session");
    fs::create_dir_all(&session_root).expect("create session directory");
    let cache_root = portable.join(".cache");
    let session = SessionState::with_roots(session_root, cache_root.clone());
    let fixture = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("tests")
        .join("fixtures")
        .join("images.7z");

    let inspected = session
        .inspect_paths(&[fixture.to_string_lossy().into_owned()])
        .expect("inspect 7z fixture");
    assert_eq!(inspected.len(), 1);
    assert_eq!(inspected[0].kind, "archive");
    assert_eq!(inspected[0].mime, "application/x-7z-compressed");

    let extracted = session
        .extract_archive(&inspected[0].token)
        .expect("extract 7z fixture");
    assert_eq!(extracted.len(), 2);
    assert_eq!(extracted[0].name, "first.png");
    assert_eq!(extracted[1].name, "second.png");
    assert!(extracted.iter().all(|entry| !entry.image_id.is_empty()));
    assert!(extracted.iter().all(|entry| {
        entry.kind == "image"
            && entry.mime == "image/png"
            && entry.header.starts_with(b"\x89PNG\r\n\x1a\n")
    }));

    let paths: Vec<PathBuf> = extracted
        .iter()
        .map(|entry| owned_image_path(&session, &entry.image_id))
        .collect();
    assert!(paths.iter().all(|path| path.starts_with(&cache_root)));
    assert_eq!(
        paths
            .iter()
            .map(|path| fs::metadata(path).expect("read extracted metadata").len())
            .collect::<Vec<_>>(),
        vec![36823, 40154]
    );

    session
        .delete_image(&extracted[0].image_id)
        .expect("delete first extracted image");
    assert!(!paths[0].exists());
    assert!(paths[1].exists());
    assert!(fixture.exists());

    session.cleanup();
    assert!(!session.zip_cache_root.exists());
    assert!(!cache_root.exists());
    let _ = fs::remove_dir_all(root);
}

#[test]
fn export_session_stages_and_packs_with_7zip_then_cleans_staging() {
    let root = temp_dir("native-export");
    let cache_base = root.join("portable").join(".cache");
    let session_root = cache_base.join("session-test");
    fs::create_dir_all(&session_root).expect("create session directory");
    let session = SessionState::with_roots(session_root, cache_base.clone());
    let first_source = root.join("first.png");
    let second_source = root.join("second.png");
    fs::write(&first_source, b"\x89PNG\r\n\x1a\nfirst-output").expect("write first source");
    fs::write(&second_source, b"\x89PNG\r\n\x1a\nsecond-output").expect("write second source");
    let entries = session
        .inspect_paths(&[
            first_source.to_string_lossy().into_owned(),
            second_source.to_string_lossy().into_owned(),
        ])
        .expect("inspect export sources");
    assert_eq!(entries.len(), 2);

    let output = root.join("exported.zip");
    fs::write(&output, b"old archive").expect("write existing target");
    let target = session
        .create_save_target(output.clone())
        .expect("create export target");
    let export_token = session
        .begin_export(&target.token, Some(0))
        .expect("begin export");
    session
        .stage_export(
            &export_token,
            &entries[0].image_id,
            "混淆结果.png",
            b"\x89PNG\r\n\x1a\nfirst-output",
        )
        .expect("stage first image");
    session
        .stage_export(
            &export_token,
            &entries[1].image_id,
            "second.png",
            b"\x89PNG\r\n\x1a\nsecond-output",
        )
        .expect("stage second image");
    let staging_directory = {
        let inner = session.lock().expect("lock session");
        inner
            .exports
            .get(&export_token)
            .expect("export session")
            .directory
            .clone()
    };
    assert!(staging_directory.starts_with(&cache_base));
    assert!(staging_directory.is_dir());
    assert_eq!(
        fs::read_dir(&staging_directory)
            .expect("list staging directory")
            .count(),
        2
    );

    session.finish_export(&export_token).expect("finish export");
    assert!(output.is_file());
    assert!(!staging_directory.exists());
    {
        let inner = session.lock().expect("lock session");
        assert!(inner.exports.is_empty());
        assert!(inner.save_targets.is_empty());
    }
    let archive_file = File::open(&output).expect("open exported ZIP");
    let mut archive = zip::ZipArchive::new(archive_file).expect("parse exported ZIP");
    assert_eq!(archive.len(), 2);
    assert_eq!(
        archive
            .by_name("混淆结果.png")
            .expect("find first ZIP entry")
            .size(),
        b"\x89PNG\r\n\x1a\nfirst-output".len() as u64
    );
    assert_eq!(
        archive
            .by_name("second.png")
            .expect("find second ZIP entry")
            .size(),
        b"\x89PNG\r\n\x1a\nsecond-output".len() as u64
    );

    // 取消导出时同时移除暂存目录与保存目标，不创建不完整的目标文件。
    let cancelled_output = root.join("cancelled.zip");
    let target = session
        .create_save_target(cancelled_output.clone())
        .expect("create cancelled export target");
    let export_token = session
        .begin_export(&target.token, Some(8))
        .expect("begin cancelled export");
    session
        .stage_export(
            &export_token,
            &entries[0].image_id,
            "cancelled.png",
            b"\x89PNG\r\n\x1a\ncancelled",
        )
        .expect("stage cancelled image");
    let staging_directory = {
        let inner = session.lock().expect("lock session");
        inner
            .exports
            .get(&export_token)
            .expect("cancelled export session")
            .directory
            .clone()
    };
    session.cancel_export(&export_token).expect("cancel export");
    assert!(!staging_directory.exists());
    assert!(!cancelled_output.exists());
    session.cleanup();
    let _ = fs::remove_dir_all(root);
}
