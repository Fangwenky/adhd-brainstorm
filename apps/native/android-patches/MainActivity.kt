package __ADHD_PACKAGE_NAME__

import android.content.Context
import android.content.res.Configuration
import android.graphics.Color
import android.os.Build
import android.os.Bundle
import android.os.SystemClock
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
import androidx.core.splashscreen.SplashScreen.Companion.installSplashScreen
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import kotlin.math.max
import kotlin.math.roundToInt

class MainActivity : TauriActivity() {
  private companion object {
    const val PREFS_NAME = "adhd_brainstorm_prefs"
    const val KEY_LAST_THEME = "last_theme"
    const val THEME_PAPER = "paper"
    const val THEME_STAR = "star"
    const val SURFACE_PAPER_HEX = "#FAF9F6"
    const val SURFACE_STAR_HEX = "#0D0D0F"
    const val SPLASH_MAX_HOLD_MS = 3_000L
    const val JS_BRIDGE_NAME = "AdhdAndroidBridge"
  }

  @Volatile
  private var firstFrameReady: Boolean = false

  @Volatile
  private var currentTheme: String = THEME_PAPER

  @Volatile
  private var lastInsetsJson: String = """{"top":0,"bottom":0,"left":0,"right":0,"ime":0}"""

  private var splashStartUptimeMs: Long = 0L
  private var tauriWebView: WebView? = null

  override fun onCreate(savedInstanceState: Bundle?) {
    splashStartUptimeMs = SystemClock.uptimeMillis()
    currentTheme = resolveStartupTheme()

    // Select theme matching the last persisted theme BEFORE installing SplashScreen & super.onCreate
    // so Android paints the exact Starfield Dark (#0D0D0F) or Paper Light (#FAF9F6) canvas with zero white flash.
    setTheme(
      if (currentTheme == THEME_STAR) {
        R.style.Theme_AdhdBrainstorm_Splash_Star
      } else {
        R.style.Theme_AdhdBrainstorm_Splash_Paper
      }
    )

    val splashScreen = installSplashScreen()
    splashScreen.setKeepOnScreenCondition {
      !firstFrameReady && (SystemClock.uptimeMillis() - splashStartUptimeMs) < SPLASH_MAX_HOLD_MS
    }

    super.onCreate(savedInstanceState)

    configureEdgeToEdge()
    applyNativeThemeChrome(currentTheme)
    registerNativeBackHandler()
  }

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    tauriWebView = webView

    // Match WebView canvas background immediately so overscroll/startup never flashes white.
    webView.setBackgroundColor(resolveSurfaceColor(currentTheme))

    // Disable Android WebView's built-in page zoom controls so apps/web's own Canvas 2D
    // two-finger pinch-zoom works with zero interference.
    webView.settings.apply {
      setSupportZoom(false)
      builtInZoomControls = false
      displayZoomControls = false
    }

    webView.addJavascriptInterface(AndroidBridgeInterface(), JS_BRIDGE_NAME)
    attachWindowInsetsBridge(webView)
  }

  private fun resolveStartupTheme(): String {
    val prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    val saved = prefs.getString(KEY_LAST_THEME, null)
    if (saved == THEME_STAR || saved == THEME_PAPER) {
      return saved
    }
    val uiMode = resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK
    return if (uiMode == Configuration.UI_MODE_NIGHT_YES) THEME_STAR else THEME_PAPER
  }

  private fun normalizeTheme(raw: String?): String {
    return when (raw?.trim()?.lowercase()) {
      THEME_STAR, "dark" -> THEME_STAR
      else -> THEME_PAPER
    }
  }

  private fun resolveSurfaceColor(theme: String): Int {
    return Color.parseColor(if (theme == THEME_STAR) SURFACE_STAR_HEX else SURFACE_PAPER_HEX)
  }

  @Suppress("DEPRECATION")
  private fun configureEdgeToEdge() {
    WindowCompat.setDecorFitsSystemWindows(window, false)
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.VANILLA_ICE_CREAM) {
      window.statusBarColor = Color.TRANSPARENT
      window.navigationBarColor = Color.TRANSPARENT
    }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      window.isNavigationBarContrastEnforced = false
    }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
      val lp = window.attributes
      lp.layoutInDisplayCutoutMode =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
          WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS
        } else {
          WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
        }
      window.attributes = lp
    }
  }

  private fun applyNativeThemeChrome(theme: String) {
    val isDark = theme == THEME_STAR
    val surfaceColor = resolveSurfaceColor(theme)

    window.decorView.setBackgroundColor(surfaceColor)
    tauriWebView?.setBackgroundColor(surfaceColor)

    val controller = WindowInsetsControllerCompat(window, window.decorView)
    controller.isAppearanceLightStatusBars = !isDark
    controller.isAppearanceLightNavigationBars = !isDark
  }

  private fun attachWindowInsetsBridge(webView: WebView) {
    ViewCompat.setOnApplyWindowInsetsListener(webView) { _, windowInsets ->
      val bars =
        windowInsets.getInsets(
          WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
        )
      val ime = windowInsets.getInsets(WindowInsetsCompat.Type.ime())
      val density = resources.displayMetrics.density.coerceAtLeast(1f)

      val top = max(0, (bars.top / density).roundToInt())
      val bottom = max(0, (bars.bottom / density).roundToInt())
      val left = max(0, (bars.left / density).roundToInt())
      val right = max(0, (bars.right / density).roundToInt())
      val imeHeight = max(0, (ime.bottom / density).roundToInt())

      val json =
        """{"top":$top,"bottom":$bottom,"left":$left,"right":$right,"ime":$imeHeight}"""
      lastInsetsJson = json
      dispatchInsetsToWebView(webView, json)

      // Return insets untouched so Edge-to-Edge canvas draws behind transparent system bars.
      windowInsets
    }
    ViewCompat.requestApplyInsets(webView)
  }

  private fun dispatchInsetsToWebView(webView: WebView, insetsJson: String) {
    val script =
      """
      (function() {
        var insets = $insetsJson;
        window.__ADHD_NATIVE_INSETS__ = insets;
        if (typeof window.__abUpdateNativeSafeArea === "function") {
          try { window.__abUpdateNativeSafeArea(insets); } catch (_) {}
        }
        try {
          window.dispatchEvent(new CustomEvent("adhd:native-insets", { detail: insets }));
        } catch (_) {}
      })();
      """.trimIndent()
    webView.post {
      webView.evaluateJavascript(script, null)
    }
  }

  private fun registerNativeBackHandler() {
    onBackPressedDispatcher.addCallback(
      this,
      object : OnBackPressedCallback(true) {
        override fun handleOnBackPressed() {
          val webView = tauriWebView
          if (webView == null) {
            moveTaskToBack(true)
            return
          }
          val script =
            """
            (function() {
              try {
                if (typeof window.__ADHD_HANDLE_NATIVE_BACK__ === "function") {
                  return Boolean(window.__ADHD_HANDLE_NATIVE_BACK__());
                }
                if (typeof window.__abNativeBack === "function") {
                  return Boolean(window.__abNativeBack());
                }
              } catch (_) {}
              return false;
            })();
            """.trimIndent()
          webView.evaluateJavascript(script) { result ->
            if (result != "true") {
              runOnUiThread {
                moveTaskToBack(true)
              }
            }
          }
        }
      }
    )
  }

  private inner class AndroidBridgeInterface {
    @JavascriptInterface
    fun setTheme(theme: String?) {
      val normalized = normalizeTheme(theme)
      currentTheme = normalized
      getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        .edit()
        .putString(KEY_LAST_THEME, normalized)
        .apply()
      runOnUiThread {
        applyNativeThemeChrome(normalized)
      }
    }

    @JavascriptInterface
    fun signalFirstFrameReady() {
      firstFrameReady = true
    }

    @JavascriptInterface
    fun getInsetsJson(): String {
      return lastInsetsJson
    }

    @JavascriptInterface
    fun getSavedTheme(): String {
      return currentTheme
    }

    @JavascriptInterface
    fun moveTaskToBack() {
      runOnUiThread {
        this@MainActivity.moveTaskToBack(true)
      }
    }
  }
}
