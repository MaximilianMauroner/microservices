package net.mauroner.tools

import java.io.IOException
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL

/** Follows redirects by hand, so each hop is checked before anything is sent to it. */
fun <T> httpsGet(address: String, headers: (URL) -> Map<String, String>, allows: (URL) -> Boolean, read: (HttpURLConnection, InputStream) -> T): T {
    var url = URL(address)
    repeat(6) {
        if (url.protocol != "https" || !allows(url)) throw IOException("Refused address")
        val connection = url.openConnection() as HttpURLConnection
        connection.instanceFollowRedirects = false
        connection.connectTimeout = 15_000
        connection.readTimeout = 30_000
        headers(url).forEach { (name, value) -> connection.setRequestProperty(name, value) }
        try {
            when (connection.responseCode) {
                200 -> return connection.inputStream.use { read(connection, it) }
                301, 302, 303, 307, 308 -> url = URL(url, connection.getHeaderField("Location") ?: throw IOException("Empty redirect"))
                else -> throw IOException("HTTP ${connection.responseCode}")
            }
        } finally {
            connection.disconnect()
        }
    }
    throw IOException("Too many redirects")
}
