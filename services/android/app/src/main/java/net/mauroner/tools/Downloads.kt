package net.mauroner.tools

import android.content.ContentValues
import android.content.Context
import android.os.Environment
import android.provider.MediaStore
import android.webkit.CookieManager
import java.io.IOException

/**
 * Saves a file to Downloads. Android's DownloadManager is not used because it repeats the session cookie on
 * redirects, also to other hosts.
 */
fun saveDownload(context: Context, address: String, name: String, mimeType: String?): Boolean = try {
    httpsGet(
        address,
        headers = { url ->
            val cookie = if (Rules.isAppUrl(url.toString())) CookieManager.getInstance().getCookie(url.toString()) else null
            if (cookie == null) emptyMap() else mapOf("Cookie" to cookie)
        },
        allows = { true },
    ) { _, input ->
        val resolver = context.contentResolver
        val values = ContentValues().apply {
            put(MediaStore.Downloads.DISPLAY_NAME, name)
            if (!mimeType.isNullOrBlank()) put(MediaStore.Downloads.MIME_TYPE, mimeType)
            put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS)
            put(MediaStore.Downloads.IS_PENDING, 1)
        }
        val target = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values) ?: throw IOException("No download entry")
        try {
            (resolver.openOutputStream(target) ?: throw IOException("No output")).use { input.copyTo(it) }
            resolver.update(target, ContentValues().apply { put(MediaStore.Downloads.IS_PENDING, 0) }, null, null)
        } catch (error: IOException) {
            resolver.delete(target, null, null)
            throw error
        }
        true
    }
} catch (_: IOException) {
    false
} catch (_: IllegalArgumentException) {
    false
}
