package com.aiagent.app.ui.components

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateContentSize
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.AccountTree
import androidx.compose.material.icons.rounded.Bookmark
import androidx.compose.material.icons.rounded.BookmarkRemove
import androidx.compose.material.icons.rounded.Check
import androidx.compose.material.icons.rounded.ChevronRight
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.Code
import androidx.compose.material.icons.rounded.EditNote
import androidx.compose.material.icons.rounded.Folder
import androidx.compose.material.icons.rounded.Memory
import androidx.compose.material.icons.rounded.StopCircle
import androidx.compose.material.icons.rounded.Terminal
import androidx.compose.material.icons.rounded.Visibility
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.aiagent.app.LiveTool
import com.aiagent.app.data.AppJson
import com.aiagent.app.data.Msg
import com.aiagent.app.data.SubAgent
import com.aiagent.app.data.ToolCall
import com.aiagent.app.data.fmtDuration
import com.aiagent.app.ui.theme.AC
import com.aiagent.app.ui.theme.Mono
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject

data class ToolMeta(val icon: ImageVector, val label: String, val color: Color)

fun toolMeta(name: String): ToolMeta = when (name) {
    "bash" -> ToolMeta(Icons.Rounded.Terminal, "Терминал", AC.Green)
    "read_file" -> ToolMeta(Icons.Rounded.Visibility, "Чтение файла", AC.Blue)
    "write_file" -> ToolMeta(Icons.Rounded.Code, "Запись файла", AC.Violet)
    "edit_file" -> ToolMeta(Icons.Rounded.EditNote, "Правка файла", AC.Violet)
    "list_files" -> ToolMeta(Icons.Rounded.Folder, "Список файлов", AC.Blue)
    "memory_save" -> ToolMeta(Icons.Rounded.Bookmark, "Запомнить", AC.Amber)
    "memory_delete" -> ToolMeta(Icons.Rounded.BookmarkRemove, "Забыть", AC.Amber)
    "spawn_agents" -> ToolMeta(Icons.Rounded.AccountTree, "Субагенты", Color(0xFFF472B6))
    else -> ToolMeta(Icons.Rounded.Memory, name.ifBlank { "Инструмент" }, AC.TextDim)
}

private fun safeArgs(raw: String): JsonObject? = runCatching { AppJson.parseToJsonElement(raw.ifBlank { "{}" }).jsonObject }.getOrNull()
private fun JsonObject.s(k: String): String? = (this[k] as? JsonPrimitive)?.contentOrNull

/** Достаёт значение поля из недописанного JSON (пока модель ещё печатает аргументы). */
private fun partialField(raw: String, key: String): String? {
    val i = raw.indexOf("\"$key\"")
    if (i < 0) return null
    val q = raw.indexOf('"', raw.indexOf(':', i) + 1)
    if (q < 0) return null
    val sb = StringBuilder()
    var j = q + 1
    while (j < raw.length) {
        val ch = raw[j]
        if (ch == '\\' && j + 1 < raw.length) {
            when (raw[j + 1]) { 'n' -> sb.append('\n'); 't' -> sb.append('\t'); '"' -> sb.append('"'); '\\' -> sb.append('\\'); else -> sb.append(raw[j + 1]) }
            j += 2; continue
        }
        if (ch == '"') break
        sb.append(ch); j++
    }
    return sb.toString()
}

private val LANG_BY_EXT = mapOf(
    "py" to "python", "js" to "javascript", "mjs" to "javascript", "ts" to "typescript", "sh" to "bash", "json" to "json",
    "html" to "html", "xml" to "xml", "css" to "css", "md" to "markdown", "yml" to "yaml", "yaml" to "yaml", "sql" to "sql",
    "go" to "go", "rs" to "rust", "java" to "java", "kt" to "kotlin", "c" to "c", "cpp" to "cpp", "rb" to "ruby", "php" to "php",
)

enum class ToolState { PREP, RUN, OK, FAIL, STOPPED }

@Composable
fun ToolCard(call: ToolCall, result: Msg?, live: LiveTool?, turnLive: Boolean, modifier: Modifier = Modifier) {
    val meta = toolMeta(call.name)
    val args = remember(call.arguments) { safeArgs(call.arguments) }
    val isAgents = call.name == "spawn_agents"
    val state = when {
        result != null -> if (result.meta.ok != false && result.meta.error == null) ToolState.OK else ToolState.FAIL
        live != null -> ToolState.RUN
        turnLive -> ToolState.PREP
        else -> ToolState.STOPPED
    }
    val summary = remember(call.arguments, isAgents) {
        if (isAgents) {
            runCatching { args?.get("agents")?.let { it as? kotlinx.serialization.json.JsonArray }?.mapNotNull { (it as? JsonObject)?.s("name") }?.joinToString(", ") }.getOrNull() ?: ""
        } else {
            (args?.let { it.s("command") ?: it.s("path") ?: it.s("text") ?: it["id"]?.toString()?.let { id -> "#$id" } }
                ?: partialField(call.arguments, "command") ?: partialField(call.arguments, "path") ?: "")
                .lineSequence().firstOrNull() ?: ""
        }
    }
    var open by rememberSaveable(call.id) { mutableStateOf<Boolean?>(null) }
    val autoOpen = (state == ToolState.RUN && (call.name == "bash" || isAgents)) || (isAgents && state == ToolState.OK)
    val expanded = open ?: autoOpen
    val chevron by animateFloatAsState(if (expanded) 90f else 0f, label = "chev")
    val shape = RoundedCornerShape(16.dp)
    val borderColor = when (state) {
        ToolState.RUN, ToolState.PREP -> meta.color.copy(alpha = 0.45f)
        ToolState.FAIL -> AC.Red.copy(alpha = 0.45f)
        else -> AC.Stroke
    }
    Column(
        modifier.fillMaxWidth().clip(shape).background(AC.Surface.copy(alpha = 0.9f)).border(1.dp, borderColor, shape).animateContentSize(),
    ) {
        Row(
            Modifier.fillMaxWidth().clickable { open = !expanded }.padding(horizontal = 12.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            IconBubble(meta.icon, meta.color, size = 30.dp)
            Spacer(Modifier.width(10.dp))
            Column(Modifier.weight(1f)) {
                Text(meta.label, style = MaterialTheme.typography.labelLarge, color = AC.Text)
                if (summary.isNotBlank()) {
                    Text(summary, style = TextStyle(fontFamily = Mono, fontSize = 12.sp), color = AC.TextDim, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            }
            Spacer(Modifier.width(8.dp))
            StatusBadge(state, result, live)
            Icon(Icons.Rounded.ChevronRight, null, Modifier.size(20.dp).rotate(chevron), tint = AC.TextFaint)
        }
        if (state == ToolState.RUN && !live?.progress.isNullOrBlank() && !expanded) {
            Text(live!!.progress, Modifier.padding(start = 52.dp, end = 12.dp, bottom = 10.dp), style = MaterialTheme.typography.bodySmall, color = AC.TextDim, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        AnimatedVisibility(expanded, enter = expandVertically() + fadeIn(), exit = shrinkVertically() + fadeOut()) {
            Column(Modifier.fillMaxWidth().padding(start = 12.dp, end = 12.dp, bottom = 12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                ToolBody(call, args, result, live, isAgents)
            }
        }
    }
}

@Composable
private fun StatusBadge(state: ToolState, result: Msg?, live: LiveTool?) {
    val (text, color) = when (state) {
        ToolState.PREP -> "готовлю" to AC.TextDim
        ToolState.RUN -> "выполняется" to AC.Blue
        ToolState.OK -> (result?.meta?.durationMs?.let(::fmtDuration) ?: "готово") to AC.Green
        ToolState.FAIL -> (result?.meta?.exitCode?.let { "код $it" } ?: "ошибка") to AC.Red
        ToolState.STOPPED -> "прервано" to AC.Amber
    }
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp), modifier = Modifier.padding(end = 4.dp)) {
        when (state) {
            ToolState.PREP, ToolState.RUN -> CircularProgressIndicator(Modifier.size(12.dp), color = color, strokeWidth = 1.6.dp)
            ToolState.OK -> Icon(Icons.Rounded.Check, null, Modifier.size(14.dp), tint = color)
            ToolState.FAIL -> Icon(Icons.Rounded.Close, null, Modifier.size(14.dp), tint = color)
            ToolState.STOPPED -> Icon(Icons.Rounded.StopCircle, null, Modifier.size(14.dp), tint = color)
        }
        Text(text, style = MaterialTheme.typography.labelSmall, color = color)
    }
}

@Composable
private fun Label(text: String) = Text(text, style = MaterialTheme.typography.labelSmall, color = AC.TextFaint)

@Composable
private fun ToolBody(call: ToolCall, args: JsonObject?, result: Msg?, live: LiveTool?, isAgents: Boolean) {
    if (isAgents) {
        val specs = args?.get("agents") as? kotlinx.serialization.json.JsonArray
        val agents = result?.meta?.agents ?: live?.agents ?: specs?.mapNotNull { e ->
            (e as? JsonObject)?.let { SubAgent(it.s("name") ?: "", it.s("task") ?: "", "wait", 0, "", emptyList(), null, "") }
        } ?: emptyList()
        SubAgentsPanel(agents)
        if (result != null && result.meta.agents == null && result.text.isNotBlank()) OutputPre(result.text, AC.Red)
        return
    }
    val raw = call.arguments
    when (call.name) {
        "bash" -> {
            Label("Команда")
            CodeBlock(args?.s("command") ?: partialField(raw, "command") ?: raw, "bash", maxCollapsedLines = 14)
        }
        "write_file" -> {
            val path = args?.s("path") ?: partialField(raw, "path") ?: ""
            Label(path)
            CodeBlock((args?.s("content") ?: partialField(raw, "content") ?: "").take(100_000), LANG_BY_EXT[path.substringAfterLast('.', "")] ?: "", maxCollapsedLines = 18)
        }
        "edit_file" -> {
            Label(args?.s("path") ?: partialField(raw, "path") ?: "")
            DiffView(args?.s("old_text") ?: partialField(raw, "old_text") ?: "", args?.s("new_text") ?: partialField(raw, "new_text") ?: "")
        }
        "memory_save" -> {
            Label("Запись")
            Text(args?.s("text") ?: partialField(raw, "text") ?: "", style = MaterialTheme.typography.bodyMedium, color = AC.Text)
        }
        "read_file", "list_files", "memory_delete" -> {}
        else -> if (raw.isNotBlank()) { Label("Аргументы"); OutputPre(raw, AC.TextDim) }
    }
    val out = result?.text ?: live?.output.orEmpty()
    if (live != null && result == null && live.progress.isNotBlank()) {
        Text(live.progress, style = MaterialTheme.typography.bodySmall, color = AC.Blue)
    }
    if (out.isNotBlank()) {
        Label(if (result != null) "Результат" else "Вывод")
        OutputPre(out, if (result?.meta?.ok == false) Color(0xFFFCA5A5) else Color(0xFFCBD5E1))
    }
}

@Composable
fun OutputPre(text: String, color: Color) {
    val shown = remember(text) { if (text.length > 20_000) "…\n" + text.takeLast(20_000) else text }
    val shape = RoundedCornerShape(12.dp)
    Box(
        Modifier.fillMaxWidth().heightIn(max = 340.dp).clip(shape).background(AC.CodeBg).border(1.dp, AC.Stroke, shape)
            .verticalScroll(rememberScrollState(), reverseScrolling = true),
    ) {
        Box(Modifier.horizontalScroll(rememberScrollState()).padding(12.dp)) {
            Text(shown, style = TextStyle(fontFamily = Mono, fontSize = 12.sp, lineHeight = 17.sp), color = color, softWrap = false)
        }
    }
}

@Composable
private fun DiffView(old: String, new: String) {
    val shape = RoundedCornerShape(12.dp)
    Column(Modifier.fillMaxWidth().clip(shape).background(AC.CodeBg).border(1.dp, AC.Stroke, shape).horizontalScroll(rememberScrollState()).padding(vertical = 6.dp)) {
        old.lineSequence().forEach { l ->
            Text("- $l", Modifier.background(Color(0x22F87171)).padding(horizontal = 12.dp), style = TextStyle(fontFamily = Mono, fontSize = 12.sp, lineHeight = 17.sp), color = Color(0xFFFCA5A5), softWrap = false)
        }
        new.lineSequence().forEach { l ->
            Text("+ $l", Modifier.background(Color(0x2234D399)).padding(horizontal = 12.dp), style = TextStyle(fontFamily = Mono, fontSize = 12.sp, lineHeight = 17.sp), color = Color(0xFF86EFAC), softWrap = false)
        }
    }
}

private val SUB_STATUS = mapOf("run" to "работает", "ok" to "готово", "fail" to "ошибка", "stopped" to "остановлен", "wait" to "в очереди")

@Composable
fun SubAgentsPanel(agents: List<SubAgent>) {
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        agents.forEachIndexed { i, a -> SubAgentRow(i, a) }
    }
}

@Composable
private fun SubAgentRow(i: Int, a: SubAgent) {
    var open by rememberSaveable(a.name, i) { mutableStateOf(false) }
    val color = when (a.status) { "run" -> AC.Blue; "ok" -> AC.Green; "fail" -> AC.Red; "stopped" -> AC.Amber; else -> AC.TextFaint }
    val shape = RoundedCornerShape(12.dp)
    val t = rememberInfiniteTransition(label = "sa")
    val glow by t.animateFloat(0.35f, 1f, infiniteRepeatable(tween(900, easing = LinearEasing), androidx.compose.animation.core.RepeatMode.Reverse), label = "g")
    Column(Modifier.fillMaxWidth().clip(shape).background(AC.Surface2).border(1.dp, AC.Stroke, shape).animateContentSize()) {
        Row(Modifier.fillMaxWidth().clickable { open = !open }.padding(10.dp), verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.size(8.dp).clip(CircleShape).background(color.copy(alpha = if (a.status == "run") glow else 1f)))
            Spacer(Modifier.width(8.dp))
            Box(Modifier.size(20.dp).clip(RoundedCornerShape(6.dp)).background(AC.Surface3), contentAlignment = Alignment.Center) {
                Text("${i + 1}", style = MaterialTheme.typography.labelSmall, color = AC.TextDim)
            }
            Spacer(Modifier.width(8.dp))
            Text(a.name.ifBlank { "Агент ${i + 1}" }, style = MaterialTheme.typography.labelLarge, color = AC.Text, modifier = Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis)
            val metaText = listOfNotNull(SUB_STATUS[a.status], a.steps.takeIf { it > 0 }?.let { "шагов: $it" }, a.durationMs?.let(::fmtDuration)).joinToString(" · ")
            Text(metaText, style = MaterialTheme.typography.labelSmall, color = color)
        }
        if (a.status == "run" && a.current.isNotBlank()) {
            Text(a.current, Modifier.padding(start = 46.dp, end = 10.dp, bottom = 8.dp), style = MaterialTheme.typography.bodySmall, color = AC.TextDim, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        if (open) {
            Column(Modifier.padding(start = 12.dp, end = 12.dp, bottom = 12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Label("Задача")
                Text(a.task, style = MaterialTheme.typography.bodyMedium, color = AC.Text)
                a.log.forEach { l ->
                    val tm = toolMeta(l.tool)
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Icon(tm.icon, null, Modifier.size(14.dp), tint = when (l.ok) { false -> AC.Red; true -> AC.Green; null -> AC.Blue })
                        Spacer(Modifier.width(6.dp))
                        Text(l.sum.ifBlank { tm.label }, style = TextStyle(fontFamily = Mono, fontSize = 12.sp), color = AC.TextDim, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                }
                if (a.report.isNotBlank()) {
                    Label("Отчёт")
                    Markdown(a.report, scale = 0.92f)
                }
            }
        }
    }
}

/** Мерцающая надпись «думаю…» пока ответ не начался. */
@Composable
fun ThinkingShimmer(text: String = "Думаю…") {
    val t = rememberInfiniteTransition(label = "shimmer")
    val x by t.animateFloat(-300f, 900f, infiniteRepeatable(tween(1600, easing = LinearEasing)), label = "x")
    val brush = Brush.linearGradient(listOf(AC.TextFaint, Color.White, AC.TextFaint), start = androidx.compose.ui.geometry.Offset(x, 0f), end = androidx.compose.ui.geometry.Offset(x + 300f, 0f))
    Text(text, style = MaterialTheme.typography.bodyLarge.copy(brush = brush, fontWeight = FontWeight.SemiBold))
}
