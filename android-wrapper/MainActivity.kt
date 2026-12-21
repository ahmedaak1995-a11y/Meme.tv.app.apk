package com.dramalive.tv

import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.ActivityInfo
import android.graphics.Color
import android.os.Bundle
import android.view.KeyEvent
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import androidx.activity.OnBackPressedCallback
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors

class MainActivity : AppCompatActivity() {

    companion object {
        private const val PREFS_NAME = "dramalive_remote_cfg"
        private const val KEY_SERVER_URL = "server_base_url"
        private const val KEY_REMOTE_JSON = "remote_manifest_json"
        private const val DEFAULT_APP_URL =
            "https://ais-pre-lkphcc7w56x6omyc2sxcv3-751601959648.europe-west2.run.app/"
    }

    private lateinit var webView: WebView
    private var customView: View? = null
    private var customViewCallback: WebChromeClient.CustomViewCallback? = null
    private lateinit var rootContainer: FrameLayout
    private val ioExecutor = Executors.newSingleThreadExecutor()
    private var currentBaseUrl: String = DEFAULT_APP_URL

    inner class DramaLiveBridge {
        @JavascriptInterface
        fun setKeepScreenOn(keepOn: Boolean) {
            runOnUiThread {
                if (keepOn) {
                    window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                } else {
                    window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                }
            }
        }

        @JavascriptInterface
        fun setLandscape(landscape: Boolean) {
            runOnUiThread {
                requestedOrientation = if (landscape) {
                    ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
                } else {
                    ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
                }
            }
        }

        @JavascriptInterface
        fun saveServerUrl(newBaseUrl: String) {
            val cleaned = newBaseUrl.trim().trimEnd('/') + "/"
            if (cleaned.startsWith("http://") || cleaned.startsWith("https://")) {
                getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                    .edit()
                    .putString(KEY_SERVER_URL, cleaned)
                    .apply()
                currentBaseUrl = cleaned
                syncRemoteConfigAsync()
            }
        }

        @JavascriptInterface
        fun syncRemoteConfig() {
            syncRemoteConfigAsync()
        }

        @JavascriptInterface
        fun getCachedConfig(): String {
            return getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .getString(KEY_REMOTE_JSON, "{}") ?: "{}"
        }

        @JavascriptInterface
        fun exitApp() {
            runOnUiThread { finish() }
        }
    }

    private fun syncRemoteConfigAsync() {
        ioExecutor.execute {
            try {
                val base = currentBaseUrl.trimEnd('/')
                val url = URL("$base/api/android/config")
                val conn = (url.openConnection() as HttpURLConnection).apply {
                    requestMethod = "GET"
                    connectTimeout = 8000
                    readTimeout = 8000
                }
                if (conn.responseCode in 200..299) {
                    val body = conn.inputStream.bufferedReader().use { it.readText() }
                    val json = JSONObject(body)
                    val prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE).edit()
                    prefs.putString(KEY_REMOTE_JSON, body)
                    val appObj = json.optJSONObject("androidApp")
                    val overrideUrl = appObj?.optString("serverBaseUrl", "")?.trim().orEmpty()
                    if (overrideUrl.startsWith("http://") || overrideUrl.startsWith("https://")) {
                        val normalized = overrideUrl.trimEnd('/') + "/"
                        prefs.putString(KEY_SERVER_URL, normalized)
                        currentBaseUrl = normalized
                    }
                    prefs.apply()

                    val escaped = JSONObject.quote(body)
                    runOnUiThread {
                        if (::webView.isInitialized) {
                            webView.evaluateJavascript(
                                "window.dispatchEvent(new CustomEvent('dramalive:android-config',{detail:JSON.parse($escaped)}));",
                                null
                            )
                        }
                    }
                }
                conn.disconnect()
            } catch (_: Exception) {
                // Keep offline cached manifest silently
            }
        }
    }

    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        if (event.action == KeyEvent.ACTION_DOWN) {
            val mappedKey = when (event.keyCode) {
                KeyEvent.KEYCODE_DPAD_UP -> "ArrowUp"
                KeyEvent.KEYCODE_DPAD_DOWN -> "ArrowDown"
                KeyEvent.KEYCODE_DPAD_LEFT -> "ArrowLeft"
                KeyEvent.KEYCODE_DPAD_RIGHT -> "ArrowRight"
                KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_ENTER -> "Enter"
                KeyEvent.KEYCODE_CHANNEL_UP -> "PageUp"
                KeyEvent.KEYCODE_CHANNEL_DOWN -> "PageDown"
                KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE -> "MediaPlayPause"
                KeyEvent.KEYCODE_MENU -> "ContextMenu"
                else -> null
            }
            if (mappedKey != null && ::webView.isInitialized) {
                webView.evaluateJavascript(
                    "(function(){window.dispatchEvent(new KeyboardEvent('keydown',{key:'$mappedKey',bubbles:true}));})();",
                    null
                )
                if (mappedKey == "PageUp" || mappedKey == "PageDown" || mappedKey == "MediaPlayPause") {
                    return true
                }
            }
        }
        return super.dispatchKeyEvent(event)
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        val prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        currentBaseUrl = prefs.getString(KEY_SERVER_URL, DEFAULT_APP_URL) ?: DEFAULT_APP_URL

        window.statusBarColor = Color.parseColor("#090B10")
        window.navigationBarColor = Color.parseColor("#090B10")
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)

        rootContainer = FrameLayout(this).apply {
            setBackgroundColor(Color.parseColor("#090B10"))
        }

        webView = WebView(this).apply {
            layoutParams = FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
            setBackgroundColor(Color.parseColor("#090B10"))
            isFocusable = true
            isFocusableInTouchMode = true
            settings.apply {
                javaScriptEnabled = true
                domStorageEnabled = true
                mediaPlaybackRequiresUserGesture = false
                mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
                allowFileAccess = true
                useWideViewPort = true
                loadWithOverviewMode = true
                cacheMode = WebSettings.LOAD_DEFAULT
            }
            addJavascriptInterface(DramaLiveBridge(), "DramaLiveAndroid")
            webViewClient = object : WebViewClient() {
                override fun onPageFinished(view: WebView?, url: String?) {
                    super.onPageFinished(view, url)
                    syncRemoteConfigAsync()
                }
            }
            webChromeClient = object : WebChromeClient() {
                override fun onShowCustomView(view: View?, callback: CustomViewCallback?) {
                    if (customView != null) {
                        callback?.onCustomViewHidden()
                        return
                    }
                    customView = view
                    customViewCallback = callback
                    rootContainer.addView(
                        view,
                        FrameLayout.LayoutParams(
                            ViewGroup.LayoutParams.MATCH_PARENT,
                            ViewGroup.LayoutParams.MATCH_PARENT
                        )
                    )
                    requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
                    hideSystemBars()
                }

                override fun onHideCustomView() {
                    customView?.let { rootContainer.removeView(it) }
                    customView = null
                    customViewCallback?.onCustomViewHidden()
                    customViewCallback = null
                    requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
                    showSystemBars()
                }
            }
        }

        rootContainer.addView(webView)
        setContentView(rootContainer)

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (customView != null) {
                    webView.webChromeClient?.onHideCustomView()
                    return
                }
                webView.evaluateJavascript(
                    "(function(){return typeof window.__dramaLiveHandleBack==='function'?window.__dramaLiveHandleBack():false;})()"
                ) { result ->
                    if (result != "true") {
                        if (webView.canGoBack()) {
                            webView.goBack()
                        } else {
                            finish()
                        }
                    }
                }
            }
        })

        webView.loadUrl(currentBaseUrl)
    }

    override fun onDestroy() {
        ioExecutor.shutdownNow()
        super.onDestroy()
    }

    private fun hideSystemBars() {
        val controller = WindowCompat.getInsetsController(window, window.decorView)
        controller.systemBarsBehavior =
            WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        controller.hide(WindowInsetsCompat.Type.systemBars())
    }

    private fun showSystemBars() {
        val controller = WindowCompat.getInsetsController(window, window.decorView)
        controller.show(WindowInsetsCompat.Type.systemBars())
    }
}
