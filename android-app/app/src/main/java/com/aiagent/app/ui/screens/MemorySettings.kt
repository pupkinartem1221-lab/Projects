package com.aiagent.app.ui.screens

import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.Logout
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.AutoAwesome
import androidx.compose.material.icons.rounded.Bookmark
import androidx.compose.material.icons.rounded.Cloud
import androidx.compose.material.icons.rounded.DeleteOutline
import androidx.compose.material.icons.rounded.Devices
import androidx.compose.material.icons.rounded.Dns
import androidx.compose.material.icons.rounded.Edit
import androidx.compose.material.icons.rounded.FormatSize
import androidx.compose.material.icons.rounded.Info
import androidx.compose.material.icons.automirrored.rounded.KeyboardReturn
import androidx.compose.material.icons.rounded.Lightbulb
import androidx.compose.material.icons.rounded.Memory
import androidx.compose.material.icons.rounded.Schedule
import androidx.compose.material.icons.rounded.Vibration
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Slider
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.aiagent.app.BuildConfig
import com.aiagent.app.MainViewModel
import com.aiagent.app.data.Memory
import com.aiagent.app.ui.components.GlassCard
import com.aiagent.app.ui.components.GradientButton
import com.aiagent.app.ui.components.IconBubble
import com.aiagent.app.ui.components.Orb
import com.aiagent.app.ui.components.SectionLabel
import com.aiagent.app.ui.theme.AC
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

@Composable
fun MemoryScreen(vm: MainViewModel, onBack: () -> Unit) {
    val list by vm.memories.collectAsState()
    var adding by remember { mutableStateOf(false) }
    var editing by remember { mutableStateOf<Memory?>(null) }
    var deleting by remember { mutableStateOf<Memory?>(null) }
    LaunchedEffect(Unit) { vm.loadMemories() }
    Column(Modifier.fillMaxSize().background(AC.Bg)) {
        ScreenHeader("Память агента", "Факты, которые агент помнит во всех чатах", onBack) {
            IconButton(onClick = { adding = true }) { Icon(Icons.Rounded.Add, "Добавить", tint = AC.Violet) }
        }
        Box(Modifier.weight(1f)) {
            val l = list
            when {
                l == null -> CircularProgressIndicator(Modifier.align(Alignment.Center), color = AC.Violet)
                l.isEmpty() -> Column(Modifier.fillMaxSize().padding(32.dp), verticalArrangement = Arrangement.Center, horizontalAlignment = Alignment.CenterHorizontally) {
                    IconBubble(Icons.Rounded.Bookmark, AC.Amber, size = 64.dp)
                    Spacer(Modifier.height(14.dp))
                    Text("Память пуста", style = MaterialTheme.typography.titleMedium, color = AC.Text)
                    Spacer(Modifier.height(4.dp))
                    Text(
                        "Скажите агенту «запомни, что…» или добавьте запись сами — например, ваше имя, стек технологий или стиль ответов.",
                        style = MaterialTheme.typography.bodyMedium, color = AC.TextDim, textAlign = TextAlign.Center,
                    )
                    Spacer(Modifier.height(20.dp))
                    GradientButton("Добавить запись", onClick = { adding = true }, Modifier.widthIn(max = 280.dp).fillMaxWidth(), icon = Icons.Rounded.Add)
                }
                else -> LazyColumn(contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    items(l, key = { it.id }) { m ->
                        GlassCard(Modifier.fillMaxWidth(), padding = PaddingValues(start = 16.dp, top = 12.dp, bottom = 8.dp, end = 4.dp)) {
                            Row(verticalAlignment = Alignment.Top) {
                                Column(Modifier.weight(1f)) {
                                    Text(m.text, style = MaterialTheme.typography.bodyLarge, color = AC.Text)
                                    if (m.createdAt > 0) Text(
                                        SimpleDateFormat("d MMM yyyy, HH:mm", Locale.forLanguageTag("ru")).format(Date(m.createdAt)),
                                        Modifier.padding(top = 4.dp), style = MaterialTheme.typography.labelSmall, color = AC.TextFaint,
                                    )
                                }
                                IconButton(onClick = { editing = m }) { Icon(Icons.Rounded.Edit, "Изменить", Modifier.size(19.dp), tint = AC.TextDim) }
                                IconButton(onClick = { deleting = m }) { Icon(Icons.Rounded.DeleteOutline, "Удалить", Modifier.size(19.dp), tint = AC.Red) }
                            }
                        }
                    }
                    item { Spacer(Modifier.navigationBarsPadding()) }
                }
            }
        }
    }
    if (adding) TextInputDialog("Новая запись", "", "Что запомнить (до 500 символов)", confirm = "Добавить", multiline = true, onDismiss = { adding = false }) { vm.addMemory(it.take(500)) }
    editing?.let { m -> TextInputDialog("Изменить запись", m.text, "Текст", multiline = true, onDismiss = { editing = null }) { vm.updateMemory(m.id, it.take(500)) } }
    deleting?.let { m -> ConfirmDialog("Удалить запись?", m.text, "Удалить", { deleting = null }) { vm.deleteMemory(m.id) } }
}

@Composable
fun SettingsScreen(vm: MainViewModel, onBack: () -> Unit) {
    val ctx = LocalContext.current
    val defaults by vm.defaults.collectAsState()
    val models by vm.models.collectAsState()
    val status by vm.status.collectAsState()
    val me by vm.conn.me.collectAsState()
    val ui by vm.prefs.ui.collectAsState()
    var d by remember(defaults) { mutableStateOf(defaults) }
    var picker by remember { mutableStateOf(false) }
    var logoutAll by remember { mutableStateOf(false) }
    var changeServer by remember { mutableStateOf(false) }
    val dirty = d != defaults

    Column(Modifier.fillMaxSize().background(AC.Bg)) {
        ScreenHeader("Настройки", null, onBack)
        Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(horizontal = 16.dp)) {
            // Профиль сервера
            GlassCard(Modifier.fillMaxWidth()) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Orb(48.dp, active = false)
                    Spacer(Modifier.width(14.dp))
                    Column(Modifier.weight(1f)) {
                        Text("Ваш сервер", style = MaterialTheme.typography.titleMedium, color = AC.Text)
                        Text(vm.prefs.serverUrl.removePrefix("https://"), style = MaterialTheme.typography.bodySmall, color = AC.TextDim, maxLines = 1)
                        val until = (status?.shutdownAt ?: me?.shutdownAt)?.takeIf { it > 0 }
                        val parts = listOfNotNull(
                            me?.server?.version?.takeIf { it.isNotBlank() }?.let { "версия $it" },
                            if (status?.docker == false) "песочница недоступна" else null,
                            until?.let { "перезапуск в " + SimpleDateFormat("HH:mm", Locale.getDefault()).format(Date(it * 1000)) },
                        )
                        if (parts.isNotEmpty()) Text(parts.joinToString(" · "), style = MaterialTheme.typography.labelSmall, color = AC.TextFaint)
                    }
                }
            }

            SectionLabel("По умолчанию для новых чатов")
            ModeSwitch(d.mode, { d = d.copy(mode = it) }, Modifier.fillMaxWidth())
            Spacer(Modifier.height(8.dp))
            SettingRow(Icons.Rounded.AutoAwesome, d.model.substringAfter('/').ifBlank { "Модель по умолчанию" }, "Модель", onClick = { picker = true })
            SettingsEditor(d.settings, d.mode) { d = d.copy(settings = it) }
            Spacer(Modifier.height(14.dp))
            GradientButton("Сохранить", onClick = { vm.saveDefaults(d) }, Modifier.fillMaxWidth(), enabled = dirty)

            SectionLabel("Приложение")
            SettingRow(Icons.Rounded.Lightbulb, "Показывать размышления", "Ход мыслей модели над ответом", tint = AC.Amber, trailing = {
                Switch(ui.showReasoning, { v -> vm.prefs.updateUi { it.copy(showReasoning = v) } }, colors = switchColors())
            })
            SettingRow(Icons.AutoMirrored.Rounded.KeyboardReturn, "Отправка клавишей Enter", "Иначе Enter — новая строка", tint = AC.Blue, trailing = {
                Switch(ui.enterToSend, { v -> vm.prefs.updateUi { it.copy(enterToSend = v) } }, colors = switchColors())
            })
            SettingRow(Icons.Rounded.FormatSize, "Размер текста: ${(ui.textScale * 100).toInt()}%", null, tint = AC.Green)
            Slider(ui.textScale, { v -> vm.prefs.updateUi { it.copy(textScale = (v * 20).toInt() / 20f) } }, valueRange = 0.85f..1.3f, colors = sliderColors(), modifier = Modifier.padding(horizontal = 12.dp))

            SectionLabel("Сервер и аккаунт")
            SettingRow(Icons.Rounded.Dns, "Сменить сервер", vm.prefs.serverUrl.removePrefix("https://"), tint = AC.Blue, onClick = { changeServer = true })
            SettingRow(Icons.Rounded.Cloud, "Автопоиск через GitHub", vm.prefs.repo, tint = AC.TextDim)
            SettingRow(Icons.Rounded.Devices, "Выйти на всех устройствах", "Завершить все сессии", tint = AC.Amber, onClick = { logoutAll = true })
            SettingRow(Icons.AutoMirrored.Rounded.Logout, "Выйти", null, tint = AC.Red, onClick = { vm.logout(false) })

            SectionLabel("О приложении")
            SettingRow(Icons.Rounded.Info, "AI agent ${BuildConfig.VERSION_NAME}", "Исходный код на GitHub", tint = AC.Violet, onClick = {
                runCatching { ctx.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("https://github.com/${vm.prefs.repo}"))) }
            })
            Spacer(Modifier.height(24.dp))
            Spacer(Modifier.navigationBarsPadding())
        }
    }
    if (picker) ModelPickerSheet(models, d.model, { d = d.copy(model = it) }) { picker = false }
    if (logoutAll) ConfirmDialog("Выйти везде?", "Все устройства, включая это, потребуют повторного входа по паролю.", "Выйти везде", { logoutAll = false }) { vm.logout(true) }
    if (changeServer) ConfirmDialog("Сменить сервер?", "Вы выйдете из текущего сервера и сможете подключиться к другому.", "Сменить", { changeServer = false }) {
        vm.newChat(); vm.conn.changeServer()
    }
}
