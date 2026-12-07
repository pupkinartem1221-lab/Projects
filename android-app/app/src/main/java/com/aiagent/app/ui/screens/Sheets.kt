package com.aiagent.app.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.AutoAwesome
import androidx.compose.material.icons.automirrored.rounded.Chat
import androidx.compose.material.icons.rounded.Check
import androidx.compose.material.icons.rounded.ChevronRight
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material.icons.rounded.SmartToy
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.aiagent.app.data.ConvSettings
import com.aiagent.app.data.ModelInfo
import com.aiagent.app.ui.components.GradientButton
import com.aiagent.app.ui.components.Pill
import com.aiagent.app.ui.components.SectionLabel
import com.aiagent.app.ui.theme.AC
import java.util.Locale
import kotlin.math.roundToInt

@Composable
fun ModeSwitch(mode: String, onChange: (String) -> Unit, modifier: Modifier = Modifier) {
    val shape = RoundedCornerShape(16.dp)
    Row(modifier.clip(shape).background(AC.Surface2).border(1.dp, AC.Stroke, shape).padding(4.dp)) {
        ModeTab("Агент", Icons.Rounded.SmartToy, mode == "agent", Modifier.weight(1f)) { onChange("agent") }
        ModeTab("Чат", Icons.AutoMirrored.Rounded.Chat, mode == "chat", Modifier.weight(1f)) { onChange("chat") }
    }
}

@Composable
private fun ModeTab(text: String, icon: ImageVector, selected: Boolean, modifier: Modifier, onClick: () -> Unit) {
    val shape = RoundedCornerShape(12.dp)
    Row(
        modifier.clip(shape)
            .then(if (selected) Modifier.background(AC.Accent) else Modifier)
            .clickable(onClick = onClick)
            .padding(vertical = 10.dp),
        horizontalArrangement = Arrangement.Center,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(icon, null, Modifier.size(18.dp), tint = if (selected) Color(0xFF14102B) else AC.TextDim)
        Spacer(Modifier.width(6.dp))
        Text(text, style = MaterialTheme.typography.labelLarge, color = if (selected) Color(0xFF14102B) else AC.TextDim)
    }
}

fun modeHint(mode: String) = if (mode == "agent")
    "Агент работает в своей Linux-песочнице: пишет и запускает код, работает с файлами, ходит в интернет и может запускать субагентов."
else "Обычный диалог с моделью — быстро и без инструментов."

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ModelPickerSheet(models: List<ModelInfo>, current: String, onPick: (String) -> Unit, onDismiss: () -> Unit) {
    val state = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    var q by remember { mutableStateOf("") }
    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = state, containerColor = AC.Surface, dragHandle = null) {
        Column(Modifier.fillMaxWidth().fillMaxHeight(0.85f).padding(horizontal = 16.dp)) {
            Spacer(Modifier.height(18.dp))
            Text("Модель", style = MaterialTheme.typography.titleLarge, color = AC.Text)
            Spacer(Modifier.height(12.dp))
            OutlinedTextField(
                q, { q = it }, placeholder = { Text("Поиск модели") }, leadingIcon = { Icon(Icons.Rounded.Search, null) },
                singleLine = true, colors = fieldColors(), shape = RoundedCornerShape(14.dp), modifier = Modifier.fillMaxWidth(),
            )
            Spacer(Modifier.height(8.dp))
            val filtered = remember(models, q) { models.filter { q.isBlank() || it.id.contains(q, true) } }
            if (filtered.isEmpty()) {
                Text(if (models.isEmpty()) "Список моделей недоступен" else "Ничего не найдено", Modifier.padding(16.dp), color = AC.TextDim)
            }
            LazyColumn(Modifier.weight(1f)) {
                items(filtered, key = { it.id }) { m ->
                    val sel = m.id == current
                    Row(
                        Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).clickable { onPick(m.id); onDismiss() }
                            .background(if (sel) AC.Violet.copy(alpha = 0.12f) else Color.Transparent)
                            .padding(horizontal = 12.dp, vertical = 12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Column(Modifier.weight(1f)) {
                            Text(m.id.substringAfter('/'), style = MaterialTheme.typography.bodyLarge, color = AC.Text, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            Text(m.ownedBy ?: m.id.substringBefore('/', ""), style = MaterialTheme.typography.labelSmall, color = AC.TextFaint)
                        }
                        if (sel) Icon(Icons.Rounded.Check, null, tint = AC.Violet)
                    }
                }
            }
            Spacer(Modifier.navigationBarsPadding())
        }
    }
}

private val EFFORTS = listOf("default" to "Авто", "none" to "Нет", "minimal" to "Мин.", "low" to "Низк.", "medium" to "Средн.", "high" to "Высок.", "xhigh" to "Оч. выс.", "max" to "Макс.")
private val TOKENS = listOf(1024, 2048, 4096, 8000, 16000, 32000, 64000, 128000)

/** Редактор параметров ответа — для чата и для значений по умолчанию. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun SettingsEditor(s: ConvSettings, mode: String, onChange: (ConvSettings) -> Unit) {
    Column {
        SectionLabel("Температура")
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(if (s.temperature == null) "Авто (как у модели)" else String.format(Locale.US, "%.2f", s.temperature), Modifier.weight(1f), color = AC.Text)
            Text("Авто", style = MaterialTheme.typography.labelMedium, color = AC.TextDim)
            Spacer(Modifier.width(8.dp))
            Switch(s.temperature == null, { onChange(s.copy(temperature = if (it) null else 0.7)) }, colors = switchColors())
        }
        if (s.temperature != null) {
            Slider(s.temperature.toFloat(), { onChange(s.copy(temperature = (it * 20).roundToInt() / 20.0)) }, valueRange = 0f..2f, colors = sliderColors())
        }

        SectionLabel("Глубина рассуждений")
        FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            EFFORTS.forEach { (id, label) -> Pill(label, selected = s.reasoningEffort == id) { onChange(s.copy(reasoningEffort = id)) } }
        }

        SectionLabel("Длина ответа: до ${fmtTokens(s.maxTokens)} токенов")
        val ti = TOKENS.indexOfFirst { it >= s.maxTokens }.let { if (it < 0) TOKENS.lastIndex else it }
        Slider(ti.toFloat(), { onChange(s.copy(maxTokens = TOKENS[it.roundToInt().coerceIn(0, TOKENS.lastIndex)])) }, valueRange = 0f..TOKENS.lastIndex.toFloat(), steps = TOKENS.size - 2, colors = sliderColors())

        if (mode == "agent") {
            SectionLabel("Шагов агента за ответ: ${s.maxSteps}")
            Slider(s.maxSteps.toFloat(), { onChange(s.copy(maxSteps = it.roundToInt().coerceIn(1, 500))) }, valueRange = 1f..300f, colors = sliderColors())
            Row(Modifier.fillMaxWidth().padding(top = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text("Интернет в песочнице", color = AC.Text, style = MaterialTheme.typography.bodyLarge)
                    Text("pip, npm, git, загрузки", color = AC.TextFaint, style = MaterialTheme.typography.bodySmall)
                }
                Switch(s.network, { onChange(s.copy(network = it)) }, colors = switchColors())
            }
        }

        SectionLabel("Системная инструкция")
        OutlinedTextField(
            s.systemPrompt, { onChange(s.copy(systemPrompt = it.take(20000))) },
            placeholder = { Text("Например: отвечай кратко, пиши код на Python") },
            colors = fieldColors(), shape = RoundedCornerShape(14.dp),
            modifier = Modifier.fillMaxWidth().heightIn(min = 110.dp), maxLines = 10,
        )
    }
}

fun fmtTokens(n: Int) = if (n >= 1000) "${n / 1000}K" else "$n"

@Composable
fun switchColors() = SwitchDefaults.colors(checkedTrackColor = AC.Violet, checkedThumbColor = Color(0xFF14102B), uncheckedTrackColor = AC.Surface3, uncheckedBorderColor = AC.StrokeStrong)

@Composable
fun sliderColors() = SliderDefaults.colors(thumbColor = AC.Violet, activeTrackColor = AC.Violet, inactiveTrackColor = AC.Surface3, activeTickColor = Color(0x5514102B), inactiveTickColor = AC.StrokeStrong)

@Composable
fun SettingRow(icon: ImageVector, title: String, subtitle: String? = null, tint: Color = AC.Violet, trailing: @Composable (() -> Unit)? = null, onClick: (() -> Unit)? = null) {
    Row(
        Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp))
            .then(if (onClick != null) Modifier.clickable(onClick = onClick) else Modifier)
            .padding(horizontal = 12.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        com.aiagent.app.ui.components.IconBubble(icon, tint, size = 36.dp)
        Spacer(Modifier.width(14.dp))
        Column(Modifier.weight(1f)) {
            Text(title, style = MaterialTheme.typography.bodyLarge, color = AC.Text)
            if (subtitle != null) Text(subtitle, style = MaterialTheme.typography.bodySmall, color = AC.TextDim, maxLines = 2, overflow = TextOverflow.Ellipsis)
        }
        if (trailing != null) trailing() else if (onClick != null) Icon(Icons.Rounded.ChevronRight, null, tint = AC.TextFaint)
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ChatSettingsSheet(
    mode: String,
    model: String,
    settings: ConvSettings,
    models: List<ModelInfo>,
    onMode: (String) -> Unit,
    onModel: (String) -> Unit,
    onSave: (ConvSettings) -> Unit,
    onDismiss: () -> Unit,
) {
    val state = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    var s by remember { mutableStateOf(settings) }
    var picker by remember { mutableStateOf(false) }
    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = state, containerColor = AC.Surface) {
        Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = 20.dp)) {
            Text("Настройки чата", style = MaterialTheme.typography.titleLarge, color = AC.Text)
            SectionLabel("Режим")
            ModeSwitch(mode, onMode, Modifier.fillMaxWidth())
            Text(modeHint(mode), Modifier.padding(top = 8.dp, start = 4.dp), style = MaterialTheme.typography.bodySmall, color = AC.TextFaint)
            SectionLabel("Модель")
            SettingRow(Icons.Rounded.AutoAwesome, model.substringAfter('/').ifBlank { "По умолчанию" }, model.substringBefore('/', ""), onClick = { picker = true })
            SettingsEditor(s, mode) { s = it }
            Spacer(Modifier.height(20.dp))
            GradientButton("Сохранить", onClick = { onSave(s); onDismiss() }, Modifier.fillMaxWidth())
            Spacer(Modifier.height(24.dp))
            Box(Modifier.navigationBarsPadding())
        }
    }
    if (picker) ModelPickerSheet(models, model, onModel) { picker = false }
}
