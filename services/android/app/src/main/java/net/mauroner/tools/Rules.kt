package net.mauroner.tools

import java.net.URLDecoder
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64

/** The decisions that protect the app, kept free of Android classes so unit tests cover them. */
object Rules {
    const val ORIGIN = "https://tools.mauroner.net"
    const val RELEASES_API = "https://api.github.com/repos/MaximilianMauroner/microservices/releases?per_page=100"
    private const val RELEASE_DOWNLOADS = "https://github.com/MaximilianMauroner/microservices/releases/download/"
    const val APK_NAME = "tools.apk"
    const val CHECKSUM_NAME = "tools.apk.sha256"
    private val SHORTCUT_PATHS = setOf("/reviews", "/money", "/publisher", "/links")

    /** Whether the WebView may show the address. Everything else opens in the browser. */
    fun isAppUrl(url: String): Boolean =
        url == ORIGIN || (url.startsWith(ORIGIN) && url[ORIGIN.length] in "/?#")

    fun pathOf(url: String): String? =
        if (isAppUrl(url)) url.removePrefix(ORIGIN).substringBefore('?').substringBefore('#').ifEmpty { "/" } else null

    /** A published file on the Tools site, at its long or short address. */
    fun isFileUrl(url: String): Boolean = pathOf(url)?.let { it.startsWith("/files/") || it.startsWith("/f/") } == true

    /**
     * HTML someone published. It is served from the Tools origin, so its script would act as the app: it opens in the
     * browser instead.
     */
    fun isPublishedPage(url: String): Boolean = firstSegment(url).let { it == "artifacts" || it == "p" }

    /**
     * The first part of the path as the browser and the server read it, so that `/./p/x`, `/a/../p/x`
     * and `/%61rtifacts/x` cannot pass as other addresses.
     */
    fun firstSegment(url: String): String? {
        val path = pathOf(url) ?: return null
        val segments = ArrayDeque<String>()
        path.split('/', '\\').forEach { raw ->
            when (val segment = runCatching { URLDecoder.decode(raw, "UTF-8") }.getOrDefault(raw)) {
                "", "." -> Unit
                ".." -> segments.removeLastOrNull()
                else -> segments.addLast(segment)
            }
        }
        return segments.firstOrNull()?.substringBefore('/')?.lowercase()
    }

    /** A file a Tools page made itself. */
    fun isAppBlob(url: String): Boolean = url.startsWith("blob:$ORIGIN/")

    fun isLocalPath(path: String): Boolean = path.startsWith("/") && !path.startsWith("//") && !path.contains('\\')

    fun shortcutPath(path: String?): String? = path?.takeIf { it in SHORTCUT_PATHS }

    fun randomToken(): String = base64Url(ByteArray(32).also { SecureRandom().nextBytes(it) })

    fun challengeFor(verifier: String): String = base64Url(MessageDigest.getInstance("SHA-256").digest(verifier.toByteArray()))

    private fun base64Url(bytes: ByteArray) = Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)

    fun firstLink(text: String): String? =
        Regex("""https?://[^\s<>"]+""", RegexOption.IGNORE_CASE).find(text)?.value?.trimEnd('.', ',', ')', ']')?.takeIf { it.length <= 2048 }

    fun version(value: String): List<Int>? =
        Regex("""(\d{1,3})\.(\d{1,2})\.(\d{1,2})""").matchEntire(value)?.groupValues?.drop(1)?.map(String::toInt)

    private fun compare(a: List<Int>, b: List<Int>) = a.indices.map { a[it].compareTo(b[it]) }.firstOrNull { it != 0 } ?: 0

    data class Release(val tag: String, val draft: Boolean, val prerelease: Boolean, val assets: Map<String, String>)
    data class Update(val version: String, val apkUrl: String, val checksumUrl: String)

    /** The newest published `android-v` release above the installed version, with both files from this repository. */
    fun newerRelease(releases: List<Release>, installed: String): Update? {
        val current = version(installed) ?: return null
        return releases.mapNotNull { release ->
            if (release.draft || release.prerelease || !release.tag.startsWith("android-v")) return@mapNotNull null
            val name = release.tag.removePrefix("android-v")
            val parsed = version(name) ?: return@mapNotNull null
            val apk = release.assets[APK_NAME] ?: return@mapNotNull null
            val checksum = release.assets[CHECKSUM_NAME] ?: return@mapNotNull null
            if (compare(parsed, current) <= 0 || listOf(apk, checksum).any { !it.startsWith(RELEASE_DOWNLOADS) }) return@mapNotNull null
            parsed to Update(name, apk, checksum)
        }.maxWithOrNull { a, b -> compare(a.first, b.first) }?.second
    }

    /** GitHub redirects release files to its own storage. Nothing else may serve them. */
    fun isUpdateHost(protocol: String, host: String): Boolean =
        protocol == "https" && (host == "github.com" || host == "api.github.com" || host.endsWith(".githubusercontent.com"))

    /** Reads `sha256sum` output. */
    fun checksum(text: String): String? =
        text.trim().split(Regex("\\s+")).firstOrNull()?.lowercase()?.takeIf { it.matches(Regex("[0-9a-f]{64}")) }

    fun safeFileName(name: String): String =
        name.substringAfterLast('/').substringAfterLast('\\').filterNot { it.isISOControl() }.trimStart('.').take(120).ifEmpty { "download" }
}
