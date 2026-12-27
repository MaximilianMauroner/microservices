package net.mauroner.tools

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.webkit.CookieManager
import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL

/** Signs in in a Custom Tab and trades the returned one-time code for the WebView's session. */
class SignIn(context: Context) {
    private val preferences = context.getSharedPreferences("sign-in", Context.MODE_PRIVATE)

    /** The verifier stays in this app's private storage, so the code is useless to anyone else. */
    fun open(context: Context): Boolean {
        val verifier = Rules.randomToken()
        val state = Rules.randomToken()
        preferences.edit().putString("verifier", verifier).putString("state", state).putLong("started", System.currentTimeMillis()).apply()
        val address = Uri.parse("${Rules.ORIGIN}/api/auth/native-app/authorize").buildUpon()
            .appendQueryParameter("challenge", Rules.challengeFor(verifier))
            .appendQueryParameter("state", state)
            .build()
        // This extra asks the browser for a Custom Tab without a support library.
        val tab = Intent(Intent.ACTION_VIEW, address).putExtras(Bundle().apply { putBinder("android.support.customtabs.extra.SESSION", null) })
        return try {
            context.startActivity(tab)
            true
        } catch (_: ActivityNotFoundException) {
            false
        }
    }

    /** Returns the pending code and verifier once, and only for the sign-in that this app started. */
    fun accept(redirect: Uri): Pair<String, String>? {
        val state = preferences.getString("state", null) ?: return null
        if (redirect.getQueryParameter("state") != state) return null
        val verifier = preferences.getString("verifier", null)
        val fresh = System.currentTimeMillis() - preferences.getLong("started", 0) < 10 * 60_000
        preferences.edit().clear().apply()
        val code = redirect.getQueryParameter("code")
        return if (fresh && code != null && verifier != null) code to verifier else null
    }

    /** Runs off the main thread. */
    fun redeem(code: String, verifier: String): Boolean = try {
        val connection = URL("${Rules.ORIGIN}/api/auth/native-app/session").openConnection() as HttpURLConnection
        connection.instanceFollowRedirects = false
        connection.requestMethod = "POST"
        connection.connectTimeout = 15_000
        connection.readTimeout = 30_000
        connection.doOutput = true
        connection.setRequestProperty("Content-Type", "application/json")
        connection.setRequestProperty("User-Agent", "ToolsAndroid/${BuildConfig.VERSION_NAME}")
        connection.outputStream.use { it.write(JSONObject().put("code", code).put("verifier", verifier).toString().toByteArray()) }
        val signedIn = connection.responseCode == 200
        if (signedIn) {
            val cookies = CookieManager.getInstance()
            connection.headerFields.filterKeys { it.equals("Set-Cookie", ignoreCase = true) }.values.flatten()
                .forEach { cookies.setCookie(Rules.ORIGIN, it) }
            cookies.flush()
        }
        connection.disconnect()
        signedIn
    } catch (_: IOException) {
        false
    }
}
