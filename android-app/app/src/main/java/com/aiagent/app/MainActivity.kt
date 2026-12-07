package com.aiagent.app

import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.viewModels
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Snackbar
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.unit.dp
import androidx.core.splashscreen.SplashScreen.Companion.installSplashScreen
import androidx.lifecycle.ProcessLifecycleOwner
import com.aiagent.app.data.Phase
import com.aiagent.app.ui.screens.ConnectScreen
import com.aiagent.app.ui.screens.FilesScreen
import com.aiagent.app.ui.screens.HomeScreen
import com.aiagent.app.ui.screens.LoginScreen
import com.aiagent.app.ui.screens.MemoryScreen
import com.aiagent.app.ui.screens.SettingsScreen
import com.aiagent.app.ui.theme.AC
import com.aiagent.app.ui.theme.AIAgentTheme

class MainActivity : ComponentActivity() {
    private val vm: MainViewModel by viewModels()

    override fun onCreate(savedInstanceState: Bundle?) {
        val splash = installSplashScreen()
        super.onCreate(savedInstanceState)
        val app = application as AgentApp
        splash.setKeepOnScreenCondition { app.connection.phase.value == Phase.Booting }
        enableEdgeToEdge(
            statusBarStyle = SystemBarStyle.dark(android.graphics.Color.TRANSPARENT),
            navigationBarStyle = SystemBarStyle.dark(android.graphics.Color.TRANSPARENT),
        )
        if (Build.VERSION.SDK_INT >= 29) window.isNavigationBarContrastEnforced = false
        handleShare(intent)

        setContent {
            AIAgentTheme {
                val phase by app.connection.phase.collectAsState()
                val ui by app.prefs.ui.collectAsState()
                val snack = remember { SnackbarHostState() }
                val haptic = LocalHapticFeedback.current
                LaunchedEffect(Unit) {
                    vm.events.collect { e ->
                        when (e) {
                            is UiEvent.Toast -> { snack.currentSnackbarData?.dismiss(); snack.showSnackbar(e.text) }
                            UiEvent.RunFinished -> if (ui.haptics) haptic.performHapticFeedback(HapticFeedbackType.LongPress)
                        }
                    }
                }
                Box(Modifier.fillMaxSize().background(AC.Bg)) {
                    AnimatedContent(
                        targetState = when (phase) {
                            Phase.Ready -> "ready"
                            is Phase.NeedLogin -> "login"
                            else -> "connect"
                        },
                        transitionSpec = { fadeIn(tween(350)) togetherWith fadeOut(tween(250)) },
                        label = "phase",
                    ) { key ->
                        when (key) {
                            "ready" -> MainNav(vm)
                            "login" -> LoginScreen(app, (phase as? Phase.NeedLogin)?.url ?: app.prefs.serverUrl)
                            else -> ConnectScreen(app, phase)
                        }
                    }
                    SnackbarHost(snack, Modifier.align(Alignment.BottomCenter).navigationBarsPadding().imePadding().padding(bottom = 88.dp)) { d ->
                        Snackbar(d, containerColor = AC.Surface3, contentColor = AC.Text, shape = androidx.compose.foundation.shape.RoundedCornerShape(14.dp))
                    }
                }
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handleShare(intent)
    }

    /** «Поделиться» из других приложений: текст попадает в поле ввода, картинки — во вложения. */
    private fun handleShare(intent: Intent?) {
        if (intent?.action != Intent.ACTION_SEND) return
        intent.getStringExtra(Intent.EXTRA_TEXT)?.let { t -> vm.draft.value = (vm.draft.value + "\n" + t).trim() }
        val uri: Uri? = if (Build.VERSION.SDK_INT >= 33) intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
        else @Suppress("DEPRECATION") intent.getParcelableExtra(Intent.EXTRA_STREAM)
        if (uri != null) vm.addAttachments(listOf(uri))
        intent.action = null
    }

    override fun onResume() {
        super.onResume()
        // Вернулись в приложение — быстро проверяем связь (сервер мог перезапуститься).
        val app = application as AgentApp
        if (app.connection.phase.value == Phase.Ready) vm.refreshAll()
    }
}

@androidx.compose.runtime.Composable
private fun MainNav(vm: MainViewModel) {
    var screen by rememberSaveable { mutableStateOf("home") }
    BackHandler(screen != "home") { screen = "home" }
    AnimatedContent(
        screen,
        transitionSpec = {
            if (targetState != "home") (slideInHorizontally(tween(300)) { it / 3 } + fadeIn(tween(300))) togetherWith fadeOut(tween(200))
            else fadeIn(tween(250)) togetherWith (slideOutHorizontally(tween(300)) { it / 3 } + fadeOut(tween(250)))
        },
        label = "nav",
    ) { s ->
        when (s) {
            "files" -> FilesScreen(vm) { screen = "home" }
            "memory" -> MemoryScreen(vm) { screen = "home" }
            "settings" -> SettingsScreen(vm) { screen = "home" }
            else -> HomeScreen(vm, onOpenFiles = { screen = "files" }, onOpenMemory = { screen = "memory" }, onOpenSettings = { screen = "settings" })
        }
    }
}
