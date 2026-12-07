package com.aiagent.app.ui.screens

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Dns
import androidx.compose.material.icons.rounded.Key
import androidx.compose.material.icons.automirrored.rounded.Login
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material.icons.rounded.Visibility
import androidx.compose.material.icons.rounded.VisibilityOff
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.aiagent.app.AgentApp
import com.aiagent.app.data.Phase
import com.aiagent.app.ui.components.GlassCard
import com.aiagent.app.ui.components.GradientButton
import com.aiagent.app.ui.components.Orb
import com.aiagent.app.ui.theme.AC
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

@Composable
fun AuroraBackground(content: @Composable () -> Unit) {
    Box(
        Modifier
            .fillMaxSize()
            .background(AC.Bg)
            .background(Brush.radialGradient(listOf(Color(0xFF2B1D5C).copy(alpha = 0.85f), Color.Transparent), radius = 1400f, center = androidx.compose.ui.geometry.Offset(200f, -100f)))
            .background(Brush.radialGradient(listOf(Color(0xFF0E3A4A).copy(alpha = 0.5f), Color.Transparent), radius = 1100f, center = androidx.compose.ui.geometry.Offset(1400f, 2600f))),
    ) { content() }
}

@Composable
fun fieldColors() = OutlinedTextFieldDefaults.colors(
    focusedBorderColor = AC.Violet,
    unfocusedBorderColor = AC.StrokeStrong,
    focusedContainerColor = AC.Surface.copy(alpha = 0.6f),
    unfocusedContainerColor = AC.Surface.copy(alpha = 0.6f),
    cursorColor = AC.Violet,
    focusedLeadingIconColor = AC.Violet,
    unfocusedLeadingIconColor = AC.TextDim,
)

@Composable
private fun Brand(subtitle: String, active: Boolean) {
    Column(horizontalAlignment = Alignment.CenterHorizontally) {
        Orb(132.dp, active = active)
        Spacer(Modifier.height(20.dp))
        Text(
            "AI agent",
            style = MaterialTheme.typography.headlineLarge.copy(brush = Brush.linearGradient(listOf(AC.Violet, AC.Blue, AC.Green))),
        )
        Spacer(Modifier.height(8.dp))
        AnimatedContent(subtitle, transitionSpec = { fadeIn() togetherWith fadeOut() }, label = "sub") { s ->
            Text(s, style = MaterialTheme.typography.bodyMedium, color = AC.TextDim, textAlign = TextAlign.Center)
        }
    }
}

@Composable
fun ConnectScreen(app: AgentApp, phase: Phase) {
    val scope = rememberCoroutineScope()
    var address by rememberSaveable { mutableStateOf(app.prefs.serverUrl) }
    var repo by rememberSaveable { mutableStateOf(app.prefs.repo) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var showManual by rememberSaveable { mutableStateOf(false) }
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(phase) { while (true) { now = System.currentTimeMillis(); delay(1000) } }

    val searching = phase is Phase.Booting || phase is Phase.Searching
    val subtitle = when (phase) {
        is Phase.Searching -> phase.message
        is Phase.NeedServer -> phase.error ?: "Подключите сервер, чтобы начать"
        else -> "Запуск…"
    }

    AuroraBackground {
        Column(
            Modifier.fillMaxSize().statusBarsPadding().navigationBarsPadding().imePadding().verticalScroll(rememberScrollState()).padding(24.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.Center,
        ) {
            Spacer(Modifier.height(32.dp))
            Brand(subtitle, active = searching)
            Spacer(Modifier.height(28.dp))
            AnimatedVisibility(phase is Phase.NeedServer) {
                Column(Modifier.widthIn(max = 460.dp).fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
                    val ns = phase as? Phase.NeedServer
                    if (ns != null && ns.retryAt > now) {
                        Text("Повторю поиск через ${((ns.retryAt - now) / 1000) + 1} с", style = MaterialTheme.typography.labelMedium, color = AC.TextFaint)
                        Spacer(Modifier.height(12.dp))
                    }
                    GradientButton("Найти сервер автоматически", onClick = { app.prefs.repo = repo; app.connection.retryNow() }, Modifier.fillMaxWidth(), icon = Icons.Rounded.Search)
                    Spacer(Modifier.height(10.dp))
                    TextButton(onClick = { showManual = !showManual }) { Text(if (showManual) "Скрыть ручной ввод" else "Ввести адрес вручную", color = AC.Violet) }
                    AnimatedVisibility(showManual) {
                        GlassCard(Modifier.fillMaxWidth()) {
                            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                                OutlinedTextField(
                                    address, { address = it; error = null },
                                    label = { Text("Адрес сервера") },
                                    placeholder = { Text("https://….lhr.life") },
                                    leadingIcon = { Icon(Icons.Rounded.Dns, null) },
                                    singleLine = true,
                                    isError = error != null,
                                    supportingText = error?.let { { Text(it) } },
                                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, imeAction = ImeAction.Go),
                                    keyboardActions = KeyboardActions(onGo = {
                                        scope.launch { busy = true; error = app.connection.useServer(address); busy = false }
                                    }),
                                    colors = fieldColors(),
                                    shape = RoundedCornerShape(14.dp),
                                    modifier = Modifier.fillMaxWidth(),
                                )
                                OutlinedTextField(
                                    repo, { repo = it },
                                    label = { Text("Репозиторий GitHub для автопоиска") },
                                    singleLine = true,
                                    colors = fieldColors(),
                                    shape = RoundedCornerShape(14.dp),
                                    modifier = Modifier.fillMaxWidth(),
                                )
                                GradientButton("Подключиться", onClick = {
                                    scope.launch { busy = true; app.prefs.repo = repo; error = app.connection.useServer(address); busy = false }
                                }, Modifier.fillMaxWidth(), enabled = address.isNotBlank(), loading = busy)
                            }
                        }
                    }
                    Spacer(Modifier.height(16.dp))
                    Text(
                        "Приложение само находит сервер, даже когда его адрес меняется после перезапуска.",
                        style = MaterialTheme.typography.bodySmall, color = AC.TextFaint, textAlign = TextAlign.Center,
                    )
                }
            }
            Spacer(Modifier.height(32.dp))
        }
    }
}

@Composable
fun LoginScreen(app: AgentApp, url: String) {
    val scope = rememberCoroutineScope()
    val focus = LocalFocusManager.current
    var password by remember { mutableStateOf("") }
    var visible by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val fr = remember { FocusRequester() }
    LaunchedEffect(Unit) { delay(350); runCatching { fr.requestFocus() } }
    val host = remember(url) { url.removePrefix("https://").removePrefix("http://") }

    fun submit() {
        if (password.isBlank() || busy) return
        focus.clearFocus()
        scope.launch {
            busy = true
            error = app.connection.login(password)
            busy = false
            if (error != null) password = ""
        }
    }

    AuroraBackground {
        Column(
            Modifier.fillMaxSize().statusBarsPadding().navigationBarsPadding().imePadding().verticalScroll(rememberScrollState()).padding(24.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.Center,
        ) {
            Spacer(Modifier.height(24.dp))
            Brand("Вход в ваш личный сервер", active = busy)
            Spacer(Modifier.height(32.dp))
            GlassCard(Modifier.widthIn(max = 460.dp).fillMaxWidth(), padding = androidx.compose.foundation.layout.PaddingValues(20.dp)) {
                Column(verticalArrangement = Arrangement.spacedBy(14.dp)) {
                    Text(host, style = MaterialTheme.typography.labelMedium, color = AC.TextFaint, maxLines = 1)
                    OutlinedTextField(
                        password, { password = it; error = null },
                        label = { Text("Пароль") },
                        leadingIcon = { Icon(Icons.Rounded.Key, null) },
                        trailingIcon = {
                            IconButton(onClick = { visible = !visible }) {
                                Icon(if (visible) Icons.Rounded.VisibilityOff else Icons.Rounded.Visibility, if (visible) "Скрыть" else "Показать")
                            }
                        },
                        visualTransformation = if (visible) VisualTransformation.None else PasswordVisualTransformation(),
                        singleLine = true,
                        isError = error != null,
                        supportingText = error?.let { { Text(it) } },
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password, imeAction = ImeAction.Done),
                        keyboardActions = KeyboardActions(onDone = { submit() }),
                        colors = fieldColors(),
                        shape = RoundedCornerShape(14.dp),
                        modifier = Modifier.fillMaxWidth().focusRequester(fr),
                    )
                    GradientButton("Войти", onClick = { submit() }, Modifier.fillMaxWidth(), enabled = password.isNotBlank(), loading = busy, icon = Icons.AutoMirrored.Rounded.Login)
                }
            }
            Spacer(Modifier.height(12.dp))
            TextButton(onClick = { app.connection.changeServer() }) { Text("Другой сервер", color = AC.TextDim) }
            Spacer(Modifier.size(24.dp))
        }
    }
}
