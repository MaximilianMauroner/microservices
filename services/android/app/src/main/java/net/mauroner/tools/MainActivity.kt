package net.mauroner.tools

import android.annotation.SuppressLint
import android.app.Activity
import android.app.AlertDialog
import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.content.res.Configuration
import android.graphics.drawable.ColorDrawable
import android.hardware.biometrics.BiometricManager.Authenticators
import android.hardware.biometrics.BiometricPrompt
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.CancellationSignal
import android.os.SystemClock
import android.provider.Settings
import android.util.Base64
import android.util.TypedValue
import android.view.Gravity
import android.view.KeyEvent
import android.view.View
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.view.WindowManager
import android.webkit.CookieManager
import android.webkit.RenderProcessGoneDetail
import android.webkit.URLUtil
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import android.window.OnBackInvokedDispatcher
import org.json.JSONObject
import kotlin.concurrent.thread
import kotlin.math.roundToInt

private const val FILE_REQUEST = 1
private const val MAX_BLOB_BYTES = 20 * 1024 * 1024
private const val STATE_SHARED = "shared"
private const val STATE_PERMISSION = "permission"
private const val RELOCK_AFTER_MS = 30_000L
private const val AUTHENTICATORS = Authenticators.BIOMETRIC_STRONG or Authenticators.DEVICE_CREDENTIAL

/** One WebView on the Tools site, with the native parts around it. The page gets no JavaScript bridge. */
class MainActivity : Activity() {
    private lateinit var web: WebView
    private lateinit var cover: LinearLayout
    private lateinit var coverText: TextView
    private lateinit var coverButton: Button
    private lateinit var shareBar: LinearLayout
    private lateinit var shareText: TextView
    private lateinit var signIn: SignIn
    private val preferences by lazy { getSharedPreferences("app", MODE_PRIVATE) }

    private var chooser: ValueCallback<Array<Uri>>? = null
    private var sharedFiles: List<Uri> = emptyList()
    private var returnPath = "/"
    private var unlocked = false
    private var prompting = false
    private var stoppedAt = 0L
    private val afterUnlock = mutableListOf<() -> Unit>()
    private val lockQuestion: () -> Unit = { showLockQuestion() }

    /** Set while the person is on Android's permission screen, so the update is offered again on return. */
    private var awaitingPermission = false
    private var pendingUpdate: Rules.Update? = null
    private var updateDialog: AlertDialog? = null

    private val lockEnabled get() = preferences.getBoolean("lock", false)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        signIn = SignIn(this)
        buildViews()
        applySecureFlag()
        applyColors()
        // A recreated activity gets its page back and must not handle the old intent a second time.
        if (savedInstanceState == null || !restore(savedInstanceState)) {
            // Reopening from Recents repeats the old intent, which must not share or sign in again.
            val replay = intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0
            if (replay || !handle(intent)) open("/")
        }
        if (savedInstanceState == null || savedInstanceState.getBoolean(STATE_PERMISSION)) checkForUpdate()
        if (Build.VERSION.SDK_INT >= 33) {
            onBackInvokedDispatcher.registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT) { goBack() }
        }
    }

    private fun restore(state: Bundle): Boolean {
        val history = web.restoreState(state) ?: return false
        val url = history.currentItem?.url ?: return false
        if (!Rules.isAppUrl(url) || Rules.isPublishedPage(url) || Rules.pathOf(url) == "/sign-in") return false
        @Suppress("DEPRECATION")
        setSharedFiles(state.getParcelableArrayList<Uri>(STATE_SHARED).orEmpty())
        return true
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        web.saveState(outState)
        outState.putParcelableArrayList(STATE_SHARED, ArrayList(sharedFiles))
        outState.putBoolean(STATE_PERMISSION, awaitingPermission)
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        web.settings.textZoom = (newConfig.fontScale * 100).roundToInt()
        applyColors()
    }

    override fun onResume() {
        super.onResume()
        if (!awaitingPermission) return
        awaitingPermission = false
        pendingUpdate?.let { offerUpdate(it) }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handle(intent)
    }

    private fun handle(intent: Intent): Boolean {
        when (intent.action) {
            Intent.ACTION_VIEW -> {
                val data = intent.data
                if (data != null && data.scheme == packageName && data.host == "signin") {
                    finishSignIn(data)
                    return true
                }
                val path = Rules.shortcutPath(intent.getStringExtra("path")) ?: return false
                open(path)
                return true
            }
            Intent.ACTION_SEND, Intent.ACTION_SEND_MULTIPLE -> return receiveShare(intent)
            Intent.ACTION_APPLICATION_PREFERENCES -> {
                open("/")
                offerLock()
                return true
            }
            else -> return false
        }
    }

    // Sharing

    private fun receiveShare(intent: Intent): Boolean {
        @Suppress("DEPRECATION")
        val streams: List<Uri> = if (intent.action == Intent.ACTION_SEND_MULTIPLE) {
            intent.getParcelableArrayListExtra<Uri>(Intent.EXTRA_STREAM).orEmpty()
        } else {
            listOfNotNull(intent.getParcelableExtra<Uri>(Intent.EXTRA_STREAM))
        }
        // A `file:` address could point into this app's own storage, so only content another app grants is taken.
        val files = streams.filter { it.scheme == "content" }
        if (files.isNotEmpty()) {
            setSharedFiles(files)
            open("/publisher")
            return true
        }
        val link = intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.let { Rules.firstLink(it.toString()) }
        if (link == null) {
            toast("Only files and links can be shared to Tools.")
            return false
        }
        open("/links?url=${Uri.encode(link)}")
        return true
    }

    private fun setSharedFiles(files: List<Uri>) {
        sharedFiles = files
        shareBar.visibility = if (files.isEmpty()) View.GONE else View.VISIBLE
        val count = if (files.size == 1) "the shared file" else "${files.size} shared files"
        shareText.text = "Press “Choose files” to publish $count."
    }

    // Sign-in

    private fun finishSignIn(redirect: Uri) {
        val pending = signIn.accept(redirect)
        if (pending == null) {
            if (web.url == null) open("/")
            return
        }
        showCover("Signing in…", null) {}
        thread {
            val signedIn = signIn.redeem(pending.first, pending.second)
            runOnUiThread {
                if (signedIn) {
                    open(returnPath)
                    if (!preferences.contains("lock")) offerLock()
                } else {
                    showSignIn("Sign-in did not work. Try again.")
                }
            }
        }
    }

    private fun showSignIn(message: String = "Sign in with your browser to use Tools.") {
        showCover(message, "Sign in") {
            if (!signIn.open(this)) toast("No browser is installed.")
        }
    }

    /** The site's sign-in page never shows in the WebView, because Google refuses to sign in there. */
    private fun interceptSignIn(url: String): Boolean {
        if (Rules.pathOf(url) != "/sign-in") return false
        Uri.parse(url).getQueryParameter("returnTo")?.takeIf { Rules.isLocalPath(it) && Rules.firstSegment(Rules.ORIGIN + it) != "api" }?.let { returnPath = it }
        web.stopLoading()
        showSignIn()
        return true
    }

    // WebView

    private fun open(path: String) {
        returnPath = path
        hideCover()
        // loadUrl does not ask shouldOverrideUrlLoading, so a published page is turned away here too.
        val url = Rules.ORIGIN + path
        if (Rules.isPublishedPage(url)) openOutside(Uri.parse(url))
        web.loadUrl(if (Rules.isPublishedPage(url)) Rules.ORIGIN + "/" else url)
    }

    private fun openOutside(url: Uri) {
        if (url.scheme !in setOf("https", "http", "mailto", "tel")) return
        try {
            startActivity(Intent(Intent.ACTION_VIEW, url).addCategory(Intent.CATEGORY_BROWSABLE))
        } catch (_: ActivityNotFoundException) {
            toast("No app can open this link.")
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun configure(view: WebView) {
        view.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            setGeolocationEnabled(false)
        }
        CookieManager.getInstance().setAcceptThirdPartyCookies(view, false)

        view.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val url = request.url.toString()
                if (!request.isForMainFrame) return request.url.scheme != "https" || Rules.isPublishedPage(url)
                // A published file is saved, never shown here. The server sends it to the storage host.
                if (Rules.isFileUrl(url)) {
                    download(url, URLUtil.guessFileName(url, null, null), null)
                    return true
                }
                // Also reached when a short link redirects to a published page.
                if (Rules.isAppUrl(url) && !Rules.isPublishedPage(url)) return interceptSignIn(url)
                openOutside(request.url)
                return true
            }

            // The one place every load passes, including history, restored pages, Retry and frames.
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
                if (!Rules.isPublishedPage(request.url.toString())) return null
                val message = "Published pages open in the browser. Go back to continue."
                return WebResourceResponse("text/plain", "utf-8", 403, "Forbidden", emptyMap(), message.byteInputStream())
            }

            override fun doUpdateVisitedHistory(view: WebView, url: String, isReload: Boolean) {
                interceptSignIn(url)
            }

            override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                if (!request.isForMainFrame) return
                val failed = request.url.toString()
                showCover("Tools cannot be reached. Check your connection.", "Retry") {
                    hideCover()
                    if (Rules.isAppUrl(failed)) view.loadUrl(failed) else open("/")
                }
            }

            override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                recreate()
                return true
            }
        }

        view.webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(view: WebView, callback: ValueCallback<Array<Uri>>, parameters: FileChooserParams): Boolean {
                chooser?.onReceiveValue(null)
                chooser = null
                // Shared files go only to Publisher's own picker, and only when the person presses it.
                if (sharedFiles.isNotEmpty() && Rules.pathOf(view.url.orEmpty()) == "/publisher") {
                    callback.onReceiveValue(sharedFiles.toTypedArray())
                    setSharedFiles(emptyList())
                    return true
                }
                chooser = callback
                val pick = parameters.createIntent()
                if (parameters.mode == FileChooserParams.MODE_OPEN_MULTIPLE) pick.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
                return try {
                    @Suppress("DEPRECATION")
                    startActivityForResult(pick, FILE_REQUEST)
                    true
                } catch (_: ActivityNotFoundException) {
                    chooser = null
                    false
                }
            }
        }

        view.setDownloadListener { url, _, disposition, mimeType, _ ->
            when {
                // Only the Tools site: any other host here was chosen by a page's script.
                Rules.isAppUrl(url) -> download(url, URLUtil.guessFileName(url, disposition, mimeType), mimeType)
                Rules.isAppBlob(url) -> downloadBlob(url)
                else -> toast("Open this page in the browser to save the file.")
            }
        }
    }

    private fun download(url: String, suggested: String, mimeType: String?) =
        save(Rules.safeFileName(suggested)) { context, name -> saveDownload(context, url, name, mimeType) }

    private fun save(name: String, write: (Context, String) -> Boolean) {
        toast("Downloading $name…")
        val application = applicationContext
        thread {
            val saved = write(application, name)
            runOnUiThread { toast(if (saved) "Saved to Downloads: $name" else "The download failed.") }
        }
    }

    /**
     * A file the page made itself exists only inside the page, so the app asks the page for it. This gives the page
     * no way to call the app.
     */
    private fun downloadBlob(url: String) {
        val script = """(() => {
            const link = [...document.querySelectorAll('a[download]')].find(a => a.href === ${JSONObject.quote(url)});
            if (!link) return null;
            const request = new XMLHttpRequest();
            request.open('GET', link.href, false);
            request.overrideMimeType('text/plain; charset=x-user-defined');
            request.send();
            if (request.responseText.length > $MAX_BLOB_BYTES) return null;
            let bytes = '';
            for (let i = 0; i < request.responseText.length; i++) bytes += String.fromCharCode(request.responseText.charCodeAt(i) & 255);
            return { name: link.download, data: btoa(bytes) };
        })()"""
        web.evaluateJavascript(script) { result ->
            val file = runCatching {
                val json = JSONObject(result)
                json.getString("name") to Base64.decode(json.getString("data"), Base64.DEFAULT)
            }.getOrNull()
            if (file == null) {
                toast("The download failed.")
            } else {
                val (suggested, data) = file
                save(Rules.safeFileName(suggested)) { context, name -> saveBytes(context, data, name) }
            }
        }
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        if (requestCode != FILE_REQUEST) return
        val clip: ClipData? = data?.clipData
        val uris = when {
            resultCode != RESULT_OK || data == null -> null
            clip != null -> Array(clip.itemCount) { clip.getItemAt(it).uri }
            else -> data.data?.let { arrayOf(it) }
        }
        chooser?.onReceiveValue(uris)
        chooser = null
    }

    // Back

    /** Closes an open dialog of the page first, so that Back does not leave the page and lose what was typed. */
    private fun goBack() {
        // Going back would move the hidden page and leave the cover over it.
        if (cover.visibility == View.VISIBLE) {
            moveTaskToBack(true)
            return
        }
        web.evaluateJavascript("!!document.querySelector('dialog[open],[role=dialog][data-open],[role=alertdialog][data-open]')") { open ->
            if (open == "true") {
                web.requestFocus()
                web.dispatchKeyEvent(KeyEvent(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_ESCAPE))
                web.dispatchKeyEvent(KeyEvent(KeyEvent.ACTION_UP, KeyEvent.KEYCODE_ESCAPE))
            } else {
                leaveOrGoBack()
            }
        }
    }

    private fun leaveOrGoBack() {
        if (web.canGoBack()) web.goBack() else moveTaskToBack(true)
    }

    // Android 12 and older only. Newer versions use the callback from onCreate.
    @SuppressLint("GestureBackNavigation")
    @Deprecated("Deprecated in Java")
    override fun onBackPressed() = goBack()

    // Lock

    private fun applySecureFlag() {
        if (lockEnabled) window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        else window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
    }

    override fun onStart() {
        super.onStart()
        relockIfStale()
        stoppedAt = 0L
        if (lockEnabled && !unlocked) {
            lockScreen(true)
            unlock()
        }
    }

    override fun onStop() {
        super.onStop()
        stoppedAt = SystemClock.elapsedRealtime()
        CookieManager.getInstance().flush()
    }

    private fun relockIfStale() {
        if (unlocked && stoppedAt != 0L && SystemClock.elapsedRealtime() - stoppedAt > RELOCK_AFTER_MS) unlocked = false
    }

    /** Dialogs have their own windows, which hiding the app's screen does not cover, so they wait for the unlock. */
    private fun whenUnlocked(action: () -> Unit) {
        // A new intent arrives before onStart, so the lock may be due and not yet applied.
        relockIfStale()
        if (lockEnabled && !unlocked) afterUnlock += action else action()
    }

    private fun lockScreen(locked: Boolean) {
        findViewById<View>(android.R.id.content).let { content ->
            (content as FrameLayout).getChildAt(0).visibility = if (locked) View.INVISIBLE else View.VISIBLE
        }
    }

    private fun unlock() = authenticate("Unlock Tools", onRefused = {
        // Asked for while locked and then given up, so it must not come up after a later unlock.
        afterUnlock.remove(lockQuestion)
        moveTaskToBack(true)
    }) {
        unlocked = true
        lockScreen(false)
        val waiting = afterUnlock.toList()
        afterUnlock.clear()
        waiting.forEach { it() }
    }

    private fun authenticate(title: String, onRefused: () -> Unit, onSuccess: () -> Unit) {
        if (prompting) return
        prompting = true
        val prompt = BiometricPrompt.Builder(this).setTitle(title).setAllowedAuthenticators(AUTHENTICATORS).build()
        prompt.authenticate(CancellationSignal(), mainExecutor, object : BiometricPrompt.AuthenticationCallback() {
            override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                prompting = false
                onSuccess()
            }

            override fun onAuthenticationError(code: Int, message: CharSequence) {
                prompting = false
                // A phone without any screen lock cannot lock the app, so the app must not lock the person out.
                if (code == BiometricPrompt.BIOMETRIC_ERROR_NO_DEVICE_CREDENTIAL) onSuccess() else onRefused()
            }
        })
    }

    private fun offerLock() = whenUnlocked(lockQuestion)

    private fun showLockQuestion() {
        val enabled = lockEnabled
        AlertDialog.Builder(this)
            .setTitle(if (enabled) "Turn off the app lock?" else "Lock Tools?")
            .setMessage(if (enabled) "Tools then opens without your fingerprint or screen lock." else "Ask for your fingerprint or screen lock when Tools opens. You can change this in the app's settings in Android.")
            .setPositiveButton(if (enabled) "Turn off" else "Lock") { _, _ ->
                authenticate("Confirm", onRefused = {}) {
                    preferences.edit().putBoolean("lock", !enabled).apply()
                    unlocked = true
                    lockScreen(false)
                    applySecureFlag()
                }
            }
            .setNegativeButton("Keep as is") { _, _ -> preferences.edit().putBoolean("lock", enabled).apply() }
            .show()
    }

    // Updates

    private fun checkForUpdate() {
        thread {
            val update = Updater.check() ?: return@thread
            runOnUiThread { offerUpdate(update) }
        }
    }

    private fun offerUpdate(update: Rules.Update) = whenUnlocked {
        if (isFinishing || isDestroyed) return@whenUnlocked
        pendingUpdate = update
        updateDialog?.dismiss()
        updateDialog = AlertDialog.Builder(this)
            .setTitle("Update to ${update.version}?")
            .setMessage("You have ${BuildConfig.VERSION_NAME}. The new version is downloaded from GitHub.")
            .setPositiveButton("Update") { _, _ -> installUpdate(update) }
            .setNegativeButton("Later", null)
            .show()
    }

    private fun installUpdate(update: Rules.Update) {
        if (!packageManager.canRequestPackageInstalls()) {
            toast("Allow Tools to install updates, then come back.")
            awaitingPermission = true
            startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:$packageName")))
            return
        }
        toast("Downloading the update…")
        val application = applicationContext
        thread {
            if (!Updater.install(application, update)) runOnUiThread { toast("The update failed. Tools tries again next time.") }
        }
    }

    // Views

    private fun buildViews() {
        web = WebView(this)
        configure(web)

        shareText = TextView(this).apply { setPadding(dp(16), dp(8), dp(8), dp(8)) }
        shareBar = LinearLayout(this).apply {
            gravity = Gravity.CENTER_VERTICAL
            visibility = View.GONE
            addView(shareText, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))
            addView(Button(context).apply {
                text = "Cancel"
                setOnClickListener { setSharedFiles(emptyList()) }
            })
        }

        coverText = TextView(this).apply {
            gravity = Gravity.CENTER
            setPadding(0, 0, 0, dp(16))
        }
        coverButton = Button(this)
        cover = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setPadding(dp(32), dp(32), dp(32), dp(32))
            isClickable = true
            visibility = View.GONE
            addView(coverText)
            addView(coverButton, LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT))
        }

        val page = FrameLayout(this).apply {
            addView(web)
            addView(cover)
        }
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            addView(shareBar)
            addView(page, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f))
            setOnApplyWindowInsetsListener { view, insets ->
                val bars = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout() or WindowInsets.Type.ime())
                view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
                WindowInsets.CONSUMED
            }
        }
        setContentView(root)
    }

    /** The theme changes without a new activity, so the colors and text sizes are set again here. */
    private fun applyColors() {
        val page = getColor(R.color.page)
        window.setBackgroundDrawable(ColorDrawable(page))
        cover.setBackgroundColor(page)
        @Suppress("DEPRECATION")
        run {
            window.statusBarColor = page
            window.navigationBarColor = page
        }
        val light = resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK != Configuration.UI_MODE_NIGHT_YES
        val bars = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS or WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS
        window.insetsController?.setSystemBarsAppearance(if (light) bars else 0, bars)
        // The theme's secondary text color is too faint on the page color.
        val text = getColor(R.color.on_page)
        listOf(coverText, shareText).forEach {
            it.setTextColor(text)
            it.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
        }
    }

    private fun hideCover() {
        cover.visibility = View.GONE
        web.visibility = View.VISIBLE
    }

    private fun showCover(message: String, action: String?, onAction: () -> Unit) {
        coverText.text = message
        coverButton.text = action.orEmpty()
        coverButton.visibility = if (action == null) View.GONE else View.VISIBLE
        coverButton.setOnClickListener { onAction() }
        cover.visibility = View.VISIBLE
        // Also takes the hidden page out of what screen readers see.
        web.visibility = View.INVISIBLE
    }

    private fun dp(value: Int) = (value * resources.displayMetrics.density).toInt()

    private fun toast(message: String) = Toast.makeText(this, message, Toast.LENGTH_LONG).show()
}
