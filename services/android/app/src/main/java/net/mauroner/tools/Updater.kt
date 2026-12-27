package net.mauroner.tools

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.widget.Toast
import org.json.JSONArray
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.security.MessageDigest

/**
 * Updates from this repository's GitHub releases. The checksum catches a broken download. Android's signature
 * check is what stops another publisher: an update must be signed with the installed app's key.
 */
object Updater {
    private const val MAX_APK_BYTES = 100L * 1024 * 1024
    private const val MAX_TEXT_BYTES = 2L * 1024 * 1024

    private fun <T> get(address: String, read: (InputStream) -> T): T = httpsGet(
        address,
        headers = { mapOf("User-Agent" to "ToolsAndroid/${BuildConfig.VERSION_NAME}") },
        allows = { Rules.isUpdateHost(it.protocol, it.host) },
    ) { _, input -> read(input) }

    private fun copy(input: InputStream, output: OutputStream, limit: Long) {
        val buffer = ByteArray(64 * 1024)
        var total = 0L
        while (true) {
            val count = input.read(buffer)
            if (count < 0) return
            total += count
            if (total > limit) throw IOException("File too large")
            output.write(buffer, 0, count)
        }
    }

    private fun text(address: String): String = get(address) { input ->
        ByteArrayOutputStream().also { copy(input, it, MAX_TEXT_BYTES) }.toString("UTF-8")
    }

    /** Runs off the main thread. A failed check stays silent and runs again on the next start. */
    fun check(): Rules.Update? = try {
        val json = JSONArray(text(Rules.RELEASES_API))
        val releases = (0 until json.length()).map { index ->
            val release = json.getJSONObject(index)
            val assets = release.getJSONArray("assets")
            Rules.Release(
                release.getString("tag_name"),
                release.getBoolean("draft"),
                release.getBoolean("prerelease"),
                (0 until assets.length()).map(assets::getJSONObject).associate { it.getString("name") to it.getString("browser_download_url") },
            )
        }
        Rules.newerRelease(releases, BuildConfig.VERSION_NAME)
    } catch (_: Exception) {
        null
    }

    /** Runs off the main thread. Returns false when the file does not match or cannot be handed to Android. */
    fun install(context: Context, update: Rules.Update): Boolean = try {
        val expected = Rules.checksum(text(update.checksumUrl)) ?: throw IOException("No checksum")
        val file = File(context.cacheDir, Rules.APK_NAME)
        get(update.apkUrl) { input -> file.outputStream().use { copy(input, it, MAX_APK_BYTES) } }
        val digest = MessageDigest.getInstance("SHA-256")
        file.inputStream().use { input ->
            val buffer = ByteArray(64 * 1024)
            while (true) {
                val count = input.read(buffer)
                if (count < 0) break
                digest.update(buffer, 0, count)
            }
        }
        if (digest.digest().joinToString("") { "%02x".format(it) } != expected) throw IOException("Checksum mismatch")
        commit(context, file)
        file.delete()
        true
    } catch (_: Exception) {
        false
    }

    private fun commit(context: Context, file: File) {
        val installer = context.packageManager.packageInstaller
        val parameters = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL).apply {
            setAppPackageName(context.packageName)
        }
        val id = installer.createSession(parameters)
        installer.openSession(id).use { session ->
            session.openWrite("app", 0, file.length()).use { output ->
                file.inputStream().use { it.copyTo(output) }
                session.fsync(output)
            }
            // Mutable because Android adds the result to the intent. The intent names its receiver.
            val result = PendingIntent.getBroadcast(
                context, id, Intent(context, InstallReceiver::class.java),
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE,
            )
            session.commit(result.intentSender)
        }
    }
}

/** Shows Android's own install confirmation, and says when an install failed. */
class InstallReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        when (intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)) {
            PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                @Suppress("DEPRECATION")
                val confirm = intent.getParcelableExtra<Intent>(Intent.EXTRA_INTENT) ?: return
                context.startActivity(confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            }
            PackageInstaller.STATUS_SUCCESS, PackageInstaller.STATUS_FAILURE_ABORTED -> Unit
            else -> Toast.makeText(context, "The update was not installed.", Toast.LENGTH_LONG).show()
        }
    }
}
