package io.html2apk.runtime

import android.Manifest
import android.annotation.SuppressLint
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.view.View
import android.webkit.GeolocationPermissions
import android.webkit.PermissionRequest
import android.webkit.RenderProcessGoneDetail
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.LinearLayout
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.webkit.ServiceWorkerClientCompat
import androidx.webkit.ServiceWorkerControllerCompat
import androidx.webkit.WebViewAssetLoader
import androidx.webkit.WebViewFeature
import org.json.JSONObject

private const val APP_ORIGIN = "https://appassets.androidplatform.net"

/**
 * Hosts the bundled web app. No JavaScript interface is exposed, file and content access
 * are off, and web permission requests are honoured only for the app's own origin.
 */
class MainActivity : ComponentActivity() {
    private lateinit var web: WebView
    private lateinit var config: JSONObject

    private var fileCallback: ValueCallback<Array<Uri>>? = null
    private val fileChooser = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) {
        fileCallback?.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(it.resultCode, it.data))
        fileCallback = null
    }

    private var afterPermissions: (() -> Unit)? = null
    private val permissionLauncher = registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
        afterPermissions?.invoke()
        afterPermissions = null
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        config = JSONObject(assets.open("runtime.json").bufferedReader().use { it.readText() })
        WebView.setWebContentsDebuggingEnabled(applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE != 0)

        val entry = config.getString("entry")
        val loader = WebViewAssetLoader.Builder().addPathHandler("/", SiteHandler(assets, entry)).build()
        web = WebView(this)
        configure(web.settings)
        web.webViewClient = client(loader)
        web.webChromeClient = chrome()
        interceptServiceWorkers(loader)
        setContentView(layout(web))

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (web.canGoBack()) return web.goBack()
                isEnabled = false
                onBackPressedDispatcher.onBackPressed()
            }
        })

        if (savedInstanceState == null || web.restoreState(savedInstanceState) == null) {
            web.loadUrl(if (entry == "index.html") "$APP_ORIGIN/" else "$APP_ORIGIN/${Uri.encode(entry, "/")}")
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun configure(settings: WebSettings) = with(settings) {
        javaScriptEnabled = true
        domStorageEnabled = true
        allowFileAccess = false
        allowContentAccess = false
        mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
        setGeolocationEnabled(allows("location"))
        safeBrowsingEnabled = true
        useWideViewPort = true
        loadWithOverviewMode = true
    }

    private fun client(loader: WebViewAssetLoader) = object : WebViewClient() {
        override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
            loader.shouldInterceptRequest(request.url)

        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            val url = request.url
            val origin = originOf(url)
            if (origin == APP_ORIGIN || origin in allowedOrigins()) return false
            // Opening the browser needs a tap, so scripts cannot bounce users elsewhere.
            if (config.getString("externalNavigation") == "browser" && request.hasGesture() &&
                url.scheme in setOf("https", "http", "mailto", "tel")
            ) {
                try {
                    startActivity(Intent(Intent.ACTION_VIEW, url).addCategory(Intent.CATEGORY_BROWSABLE))
                } catch (_: ActivityNotFoundException) {
                }
            }
            return true
        }

        // onReceivedSslError is deliberately not overridden: the default cancels the load.

        override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
            recreate()
            return true
        }
    }

    private fun chrome() = object : WebChromeClient() {
        override fun onShowFileChooser(view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
            fileCallback?.onReceiveValue(null)
            fileCallback = callback
            return try {
                fileChooser.launch(params.createIntent())
                true
            } catch (_: ActivityNotFoundException) {
                fileCallback = null
                false
            }
        }

        override fun onPermissionRequest(request: PermissionRequest) {
            val wanted = buildMap {
                if (originOf(request.origin) == APP_ORIGIN) {
                    if (PermissionRequest.RESOURCE_VIDEO_CAPTURE in request.resources && allows("camera")) {
                        put(PermissionRequest.RESOURCE_VIDEO_CAPTURE, Manifest.permission.CAMERA)
                    }
                    if (PermissionRequest.RESOURCE_AUDIO_CAPTURE in request.resources && allows("microphone")) {
                        put(PermissionRequest.RESOURCE_AUDIO_CAPTURE, Manifest.permission.RECORD_AUDIO)
                    }
                }
            }
            if (wanted.isEmpty()) return request.deny()
            withPermissions(wanted.values.toList()) {
                val granted = wanted.filterValues { granted(it) }.keys.toTypedArray()
                if (granted.isEmpty()) request.deny() else request.grant(granted)
            }
        }

        override fun onGeolocationPermissionsShowPrompt(origin: String, callback: GeolocationPermissions.Callback) {
            if (originOf(Uri.parse(origin)) != APP_ORIGIN || !allows("location")) return callback.invoke(origin, false, false)
            val needed = listOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION)
            withPermissions(needed) { callback.invoke(origin, needed.any { granted(it) }, false) }
        }
    }

    private fun interceptServiceWorkers(loader: WebViewAssetLoader) {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.SERVICE_WORKER_BASIC_USAGE)) return
        ServiceWorkerControllerCompat.getInstance().setServiceWorkerClient(object : ServiceWorkerClientCompat() {
            override fun shouldInterceptRequest(request: WebResourceRequest) = loader.shouldInterceptRequest(request.url)
        })
    }

    /** Android 15+ draws edge to edge, so the bar colours are painted by spacer views. */
    private fun layout(content: View): View {
        WindowCompat.setDecorFitsSystemWindows(window, false)
        val statusColor = Color.parseColor(config.getString("statusBarColor"))
        val navColor = Color.parseColor(config.getString("navigationBarColor"))
        val top = View(this).apply { setBackgroundColor(statusColor) }
        val bottom = View(this).apply { setBackgroundColor(navColor) }
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            addView(top, LinearLayout.LayoutParams(-1, 0))
            addView(content, LinearLayout.LayoutParams(-1, 0, 1f))
            addView(bottom, LinearLayout.LayoutParams(-1, 0))
        }
        ViewCompat.setOnApplyWindowInsetsListener(root) { view, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            val keyboard = insets.getInsets(WindowInsetsCompat.Type.ime())
            top.layoutParams = top.layoutParams.apply { height = bars.top }
            bottom.layoutParams = bottom.layoutParams.apply { height = maxOf(bars.bottom, keyboard.bottom) }
            view.setPadding(bars.left, 0, bars.right, 0)
            WindowInsetsCompat.CONSUMED
        }
        WindowInsetsControllerCompat(window, root).apply {
            isAppearanceLightStatusBars = Color.luminance(statusColor) > 0.5f
            isAppearanceLightNavigationBars = Color.luminance(navColor) > 0.5f
            if (config.getBoolean("fullscreen")) {
                systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
                hide(WindowInsetsCompat.Type.systemBars())
            }
        }
        return root
    }

    private fun originOf(url: Uri): String =
        "${url.scheme}://${url.host}" + if (url.port == -1) "" else ":${url.port}"

    private fun allowedOrigins(): Set<String> {
        val list = config.getJSONArray("allowedOrigins")
        return (0 until list.length()).map { list.getString(it) }.toSet()
    }

    private fun allows(name: String) = config.getJSONObject("permissions").optBoolean(name, false)

    private fun granted(permission: String) = checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED

    private fun withPermissions(permissions: List<String>, then: () -> Unit) {
        if (permissions.all { granted(it) }) return then()
        afterPermissions = then
        permissionLauncher.launch(permissions.toTypedArray())
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        web.saveState(outState)
    }

    override fun onPause() {
        web.onPause()
        super.onPause()
    }

    override fun onResume() {
        super.onResume()
        web.onResume()
    }

    override fun onDestroy() {
        web.destroy()
        super.onDestroy()
    }
}
