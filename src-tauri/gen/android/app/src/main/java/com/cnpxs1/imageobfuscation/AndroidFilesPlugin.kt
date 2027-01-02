// Android 原生文件选择与保存桥接。
// 使用 Storage Access Framework 的 ACTION_OPEN_DOCUMENT / ACTION_CREATE_DOCUMENT，
// 返回系统授予访问权限的 content:// URI 和真实显示名称；读取通过
// tauri-plugin-fs 的 ContentResolver 文件描述符通道完成，保存则直接使用
// ContentResolver.openOutputStream 写入并校验字节数。

package com.cnpxs1.imageobfuscation

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.ContentValues
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.OpenableColumns
import android.provider.MediaStore
import android.webkit.MimeTypeMap
import androidx.activity.result.ActivityResult
import app.tauri.Logger
import app.tauri.annotation.ActivityCallback
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSArray
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.io.File
import java.io.IOException
import java.io.OutputStream

@InvokeArg
class SaveDocumentArgs {
    lateinit var fileName: String
    lateinit var mimeType: String
}

@InvokeArg
class WriteDocumentArgs {
    lateinit var uri: String
    lateinit var path: String
}

@InvokeArg
class WriteDownloadArgs {
    lateinit var fileName: String
    lateinit var mimeType: String
    lateinit var path: String
}

@InvokeArg
class OpenExternalArgs {
    lateinit var url: String
}

@TauriPlugin
class AndroidFilesPlugin(private val activity: Activity) : Plugin(activity) {
    @Command
    fun pickDocuments(invoke: Invoke) {
        try {
            val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                addCategory(Intent.CATEGORY_OPENABLE)
                type = "*/*"
                putExtra(
                    Intent.EXTRA_MIME_TYPES,
                    arrayOf(
                        "image/*",
                        "application/zip",
                        "application/x-zip-compressed",
                        "application/x-zip"
                    )
                )
                putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            startActivityForResult(invoke, intent, "pickDocumentsResult")
        } catch (ex: Exception) {
            Logger.error("Failed to open Android document picker", ex)
            invoke.reject(ex.message ?: "无法打开系统文件选择器")
        }
    }

    @ActivityCallback
    fun pickDocumentsResult(invoke: Invoke, result: ActivityResult) {
        try {
            val payload = JSObject()
            val files = JSArray()
            payload.put("files", files)
            if (result.resultCode != Activity.RESULT_OK) {
                invoke.resolve(payload)
                return
            }

            val data = result.data
            val uris = mutableListOf<Uri>()
            val clipData = data?.clipData
            if (clipData != null) {
                for (index in 0 until clipData.itemCount) {
                    uris.add(clipData.getItemAt(index).uri)
                }
            } else {
                data?.data?.let { uris.add(it) }
            }

            for (uri in uris) {
                try {
                    activity.contentResolver.takePersistableUriPermission(
                        uri,
                        Intent.FLAG_GRANT_READ_URI_PERMISSION
                    )
                } catch (_: SecurityException) {
                    // 部分只授予临时权限的提供方不支持持久化，本次会话仍可读取。
                } catch (_: IllegalArgumentException) {
                    // URI 不属于可持久化授权范围，忽略即可。
                }

                val metadata = readMetadata(uri)
                val mime = activity.contentResolver.getType(uri)
                    ?: guessMimeType(metadata.first)
                files.put(JSObject().apply {
                    put("uri", uri.toString())
                    put("name", metadata.first)
                    put("size", metadata.second)
                    put("mime", mime)
                })
            }
            invoke.resolve(payload)
        } catch (ex: Exception) {
            Logger.error("Failed to read picked Android documents", ex)
            invoke.reject(ex.message ?: "读取所选文件失败")
        }
    }

    @Command
    fun saveDocument(invoke: Invoke) {
        try {
            val args = invoke.parseArgs(SaveDocumentArgs::class.java)
            val intent = Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
                addCategory(Intent.CATEGORY_OPENABLE)
                type = args.mimeType.ifBlank { "*/*" }
                putExtra(Intent.EXTRA_TITLE, args.fileName)
            }
            startActivityForResult(invoke, intent, "saveDocumentResult")
        } catch (ex: Exception) {
            Logger.error("Failed to open Android document saver", ex)
            invoke.reject(ex.message ?: "无法打开系统文件保存面板")
        }
    }

    @ActivityCallback
    fun saveDocumentResult(invoke: Invoke, result: ActivityResult) {
        try {
            val payload = JSObject()
            if (result.resultCode != Activity.RESULT_OK) {
                invoke.resolve(payload)
                return
            }
            val uri = result.data?.data
            if (uri == null) {
                invoke.resolve(payload)
                return
            }
            val writeGrant = activity.checkUriPermission(
                uri,
                android.os.Process.myPid(),
                android.os.Process.myUid(),
                Intent.FLAG_GRANT_WRITE_URI_PERMISSION
            )
            Logger.info(
                "Android save result uri=$uri flags=${result.data?.flags} writeGrant=$writeGrant"
            )
            payload.put("file", JSObject().apply {
                put("uri", uri.toString())
                put("name", readMetadata(uri).first)
                put(
                    "writable",
                    writeGrant == android.content.pm.PackageManager.PERMISSION_GRANTED
                )
            })
            invoke.resolve(payload)
        } catch (ex: Exception) {
            Logger.error("Failed to resolve Android save target", ex)
            invoke.reject(ex.message ?: "无法读取保存目标")
        }
    }

    /** 把 Rust 暂存的字节复制到系统保存目标，并返回实际写入的字节数。 */
    @Command
    fun writeDocumentFromFile(invoke: Invoke) {
        try {
            val args = invoke.parseArgs(WriteDocumentArgs::class.java)
            val source = File(args.path)
            if (!source.isFile) {
                invoke.reject("临时文件不存在")
                return
            }
            val output = openOutput(Uri.parse(args.uri))
            val written = copyToOutput(source, output)
            invoke.resolve(JSObject().apply { put("written", written) })
        } catch (ex: Exception) {
            Logger.error("Failed to write Android document", ex)
            invoke.reject(ex.message ?: "写入文件失败")
        }
    }

    /**
     * 回退路径：部分 ROM 的文档提供方不向应用登记写授权，直接通过 MediaStore
     * 写入系统“下载”目录。仅 Android 10 及以上支持免存储权限写入。
     */
    @Command
    fun writeDownloadFromFile(invoke: Invoke) {
        try {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
                invoke.reject("当前 Android 版本需要存储权限才能保存到下载目录")
                return
            }
            val args = invoke.parseArgs(WriteDownloadArgs::class.java)
            val source = File(args.path)
            if (!source.isFile) {
                invoke.reject("临时文件不存在")
                return
            }
            val resolver = activity.contentResolver
            val values = ContentValues().apply {
                put(MediaStore.MediaColumns.DISPLAY_NAME, args.fileName)
                put(
                    MediaStore.MediaColumns.MIME_TYPE,
                    args.mimeType.ifBlank { "application/octet-stream" }
                )
                put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS)
                put(MediaStore.MediaColumns.IS_PENDING, 1)
            }
            val collection = MediaStore.Downloads.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
            val uri = resolver.insert(collection, values)
                ?: throw IOException("无法在系统下载目录创建文件")
            var written = 0L
            try {
                val output = resolver.openOutputStream(uri, "w")
                    ?: throw IOException("无法打开下载目标输出流")
                written = copyToOutput(source, output)
                val completed = ContentValues().apply {
                    put(MediaStore.MediaColumns.IS_PENDING, 0)
                }
                resolver.update(uri, completed, null, null)
            } catch (ex: Exception) {
                try {
                    resolver.delete(uri, null, null)
                } catch (_: Exception) {
                    // 清理失败不掩盖原始写入错误
                }
                throw ex
            }
            invoke.resolve(JSObject().apply { put("written", written) })
        } catch (ex: Exception) {
            Logger.error("Failed to write Android download", ex)
            invoke.reject(ex.message ?: "保存到下载目录失败")
        }
    }

    /** 返回键在根页面把应用退到后台，而不是直接结束进程。 */
    @Command
    fun moveToBackground(invoke: Invoke) {
        try {
            activity.runOnUiThread {
                activity.moveTaskToBack(true)
                invoke.resolve(JSObject())
            }
        } catch (ex: Exception) {
            Logger.error("Failed to move Android task to background", ex)
            invoke.reject(ex.message ?: "无法将应用退到后台")
        }
    }

    /** 外部 http/https 链接交给系统浏览器打开，避免在应用 WebView 内加载。 */
    @Command
    fun openExternal(invoke: Invoke) {
        try {
            val args = invoke.parseArgs(OpenExternalArgs::class.java)
            val uri = Uri.parse(args.url)
            val scheme = uri.scheme?.lowercase()
            if (scheme != "http" && scheme != "https") {
                invoke.reject("仅支持 http/https 链接")
                return
            }
            val intent = Intent(Intent.ACTION_VIEW, uri).apply {
                addCategory(Intent.CATEGORY_BROWSABLE)
            }
            activity.runOnUiThread {
                try {
                    activity.startActivity(intent)
                    invoke.resolve(JSObject())
                } catch (ex: ActivityNotFoundException) {
                    Logger.error("No browser available for external URL", ex)
                    invoke.reject("未找到可用的浏览器")
                } catch (ex: Exception) {
                    Logger.error("Failed to open external URL", ex)
                    invoke.reject(ex.message ?: "无法打开外部链接")
                }
            }
        } catch (ex: Exception) {
            Logger.error("Failed to parse external URL", ex)
            invoke.reject(ex.message ?: "外部链接无效")
        }
    }

    private fun copyToOutput(source: File, output: OutputStream): Long {
        var written = 0L
        source.inputStream().use { input ->
            output.use { out ->
                val buffer = ByteArray(64 * 1024)
                while (true) {
                    val count = input.read(buffer)
                    if (count < 0) break
                    out.write(buffer, 0, count)
                    written += count
                }
                out.flush()
            }
        }
        return written
    }

    private fun openOutput(uri: Uri): OutputStream {
        val resolver = activity.contentResolver
        return try {
            resolver.openOutputStream(uri, "wt")
        } catch (_: Exception) {
            try {
                resolver.openOutputStream(uri, "w")
            } catch (second: Exception) {
                throw IOException(
                    "无法写入所选文件：${second.message ?: second.javaClass.simpleName}",
                    second
                )
            }
        } ?: throw IOException("无法打开保存目标输出流")
    }

    /** 读取系统文档提供方提供的显示名称与大小，并生成安全、可识别的文件名。 */
    private fun readMetadata(uri: Uri): Pair<String, Long> {
        var displayName = ""
        var size = 0L
        val projection = arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE)
        activity.contentResolver.query(uri, projection, null, null, null)?.use { cursor ->
            if (cursor.moveToFirst()) {
                val nameIndex = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                if (nameIndex >= 0 && !cursor.isNull(nameIndex)) {
                    displayName = cursor.getString(nameIndex)?.trim() ?: ""
                }
                val sizeIndex = cursor.getColumnIndex(OpenableColumns.SIZE)
                if (sizeIndex >= 0 && !cursor.isNull(sizeIndex)) {
                    size = cursor.getLong(sizeIndex).coerceAtLeast(0L)
                }
            }
        }

        displayName = displayName
            .substringAfterLast('/')
            .substringAfterLast('\\')
            .replace(':', '_')
            .trim()
        if (displayName.isEmpty()) {
            displayName = "document_${System.currentTimeMillis()}"
        }
        val mime = activity.contentResolver.getType(uri) ?: guessMimeType(displayName)
        if (!displayName.contains('.')) {
            val extension = extensionForMimeType(mime)
            if (extension.isNotEmpty()) displayName = "$displayName.$extension"
        }
        return displayName to size
    }

    private fun extensionForMimeType(mime: String): String {
        return when (mime.lowercase()) {
            "image/jpeg" -> "jpg"
            "image/png" -> "png"
            "image/gif" -> "gif"
            "image/webp" -> "webp"
            "image/bmp" -> "bmp"
            "application/zip", "application/x-zip-compressed", "application/x-zip" -> "zip"
            else -> MimeTypeMap.getSingleton().getExtensionFromMimeType(mime) ?: ""
        }
    }

    private fun guessMimeType(fileName: String): String {
        val extension = fileName.substringAfterLast('.', "").lowercase()
        if (extension == "zip") return "application/zip"
        return MimeTypeMap.getSingleton().getMimeTypeFromExtension(extension) ?: "*/*"
    }
}
