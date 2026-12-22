package io.html2apk.runtime

import android.content.res.AssetManager
import android.webkit.WebResourceResponse
import androidx.webkit.WebViewAssetLoader
import java.io.ByteArrayInputStream
import java.io.IOException

/** Serves assets/www at the site root, with fallbacks for static exports and SPA routes. */
class SiteHandler(private val assets: AssetManager, private val entry: String) : WebViewAssetLoader.PathHandler {
    override fun handle(path: String): WebResourceResponse {
        if (path.split('/').any { it == ".." }) return notFound()
        for (candidate in candidates(path)) {
            try {
                val stream = assets.open("www/$candidate")
                val mime = mimeType(candidate)
                val encoding = if (mime.startsWith("text/") || mime.endsWith("json")) "utf-8" else null
                return WebResourceResponse(mime, encoding, stream)
            } catch (_: IOException) {
                // Try the next candidate. Never fall through to the network.
            }
        }
        return notFound()
    }

    private fun candidates(path: String): List<String> = when {
        path.isEmpty() -> listOf(entry)
        path.endsWith("/") -> listOf("${path}index.html", entry)
        path.substringAfterLast('/').contains('.') -> listOf(path)
        else -> listOf(path, "$path.html", "$path/index.html", entry)
    }

    private fun notFound() =
        WebResourceResponse("text/plain", "utf-8", 404, "Not Found", emptyMap(), ByteArrayInputStream(ByteArray(0)))

    private fun mimeType(name: String): String = when (name.substringAfterLast('.').lowercase()) {
        "html", "htm" -> "text/html"
        "css" -> "text/css"
        "js", "mjs", "cjs" -> "text/javascript"
        "json", "map" -> "application/json"
        "webmanifest" -> "application/manifest+json"
        "svg" -> "image/svg+xml"
        "png" -> "image/png"
        "jpg", "jpeg" -> "image/jpeg"
        "gif" -> "image/gif"
        "webp" -> "image/webp"
        "avif" -> "image/avif"
        "ico" -> "image/x-icon"
        "woff" -> "font/woff"
        "woff2" -> "font/woff2"
        "ttf" -> "font/ttf"
        "otf" -> "font/otf"
        "mp3" -> "audio/mpeg"
        "ogg" -> "audio/ogg"
        "mp4" -> "video/mp4"
        "webm" -> "video/webm"
        "wasm" -> "application/wasm"
        "txt" -> "text/plain"
        else -> "application/octet-stream"
    }
}
