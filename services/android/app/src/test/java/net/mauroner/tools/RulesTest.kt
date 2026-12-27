package net.mauroner.tools

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class RulesTest {
    private val downloads = "https://github.com/MaximilianMauroner/microservices/releases/download"

    private fun release(tag: String, draft: Boolean = false, prerelease: Boolean = false, base: String = "$downloads/$tag") =
        Rules.Release(tag, draft, prerelease, mapOf("tools.apk" to "$base/tools.apk", "tools.apk.sha256" to "$base/tools.apk.sha256"))

    @Test
    fun onlyTheToolsOriginStaysInTheApp() {
        assertTrue(Rules.isAppUrl("https://tools.mauroner.net"))
        assertTrue(Rules.isAppUrl("https://tools.mauroner.net/money?a=b|c"))
        listOf(
            "http://tools.mauroner.net/", "https://tools.mauroner.net.evil.test/", "https://tools.mauroner.net@evil.test/",
            "https://evil.test/https://tools.mauroner.net/", "https://tools.mauroner.net:8443/", "javascript:alert(1)",
        ).forEach { assertFalse(it, Rules.isAppUrl(it)) }
        assertEquals("/sign-in", Rules.pathOf("https://tools.mauroner.net/sign-in?returnTo=%2F"))
    }

    @Test
    fun onlyToolsFilesAreSavedByTheApp() {
        assertTrue(Rules.isFileUrl("https://tools.mauroner.net/files/abc/notes.txt?download=1"))
        assertTrue(Rules.isFileUrl("https://tools.mauroner.net/f/abc/notes.txt"))
        assertFalse(Rules.isFileUrl("https://tools.mauroner.net/publisher"))
        assertFalse(Rules.isFileUrl("https://evil.test/files/abc/notes.txt"))
        assertTrue(Rules.isAppBlob("blob:https://tools.mauroner.net/1234"))
        assertFalse(Rules.isAppBlob("blob:https://tools.mauroner.net.evil.test/1234"))
        assertFalse(Rules.isAppBlob("blob:null/1234"))
    }

    @Test
    fun publishedPagesAreNotShownInTheApp() {
        assertTrue(Rules.isPublishedPage("https://tools.mauroner.net/artifacts/abc"))
        assertTrue(Rules.isPublishedPage("https://tools.mauroner.net/p/abc?x=1#y"))
        assertFalse(Rules.isPublishedPage("https://tools.mauroner.net/publisher"))
        assertFalse(Rules.isPublishedPage("https://tools.mauroner.net/links?url=/p/abc"))
        assertFalse(Rules.isPublishedPage("https://evil.test/p/abc"))
        listOf("/./artifacts/abc", "/x/../p/abc", "/%2e/artifacts/abc", "/%61rtifacts/abc", "//p/abc", "/artifacts%2Fabc", "/x\\..\\p/abc")
            .forEach { assertTrue(it, Rules.isPublishedPage(Rules.ORIGIN + it)) }
        assertFalse(Rules.isPublishedPage("https://tools.mauroner.net/p/../publisher"))
        assertEquals("api", Rules.firstSegment("https://tools.mauroner.net/./api/reports"))
    }

    @Test
    fun returnPathsAndShortcutsStayLocal() {
        assertTrue(Rules.isLocalPath("/links?url=x"))
        assertFalse(Rules.isLocalPath("//evil.test"))
        assertFalse(Rules.isLocalPath("/\\evil.test"))
        assertEquals("/money", Rules.shortcutPath("/money"))
        assertNull(Rules.shortcutPath("/settings"))
    }

    @Test
    fun theChallengeMatchesRfc7636() {
        assertEquals("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM", Rules.challengeFor("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"))
        assertEquals(43, Rules.randomToken().length)
    }

    @Test
    fun findsTheNewestAndroidRelease() {
        val releases = listOf(release("android-v1.0.9"), release("android-v1.0.10"), release("android-v2.0.0", draft = true), release("android-v3.0.0", prerelease = true), release("v9.0.0"))
        assertEquals("1.0.10", Rules.newerRelease(releases, "1.0.0")?.version)
        assertNull(Rules.newerRelease(releases, "1.0.10"))
        assertNull(Rules.newerRelease(listOf(release("android-v2.0.0", base = "https://evil.test")), "1.0.0"))
    }

    @Test
    fun updatesComeOnlyFromGitHubOverHttps() {
        assertTrue(Rules.isUpdateHost("https", "release-assets.githubusercontent.com"))
        assertFalse(Rules.isUpdateHost("http", "github.com"))
        assertFalse(Rules.isUpdateHost("https", "githubusercontent.com.evil.test"))
        assertEquals("a".repeat(64), Rules.checksum("${"a".repeat(64)}  tools.apk\n"))
        assertNull(Rules.checksum("<html>"))
    }

    @Test
    fun sharedTextAndFileNamesAreCleaned() {
        assertEquals("https://example.test/a?b=1", Rules.firstLink("Look (https://example.test/a?b=1)."))
        assertNull(Rules.firstLink("javascript:alert(1)"))
        assertEquals("passwd", Rules.safeFileName("../../etc/passwd"))
        assertEquals("download", Rules.safeFileName(".."))
    }
}
