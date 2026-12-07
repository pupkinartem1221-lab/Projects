package com.aiagent.app.ui.components

import android.graphics.Bitmap
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateContentSize
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Check
import androidx.compose.material.icons.rounded.ChevronRight
import androidx.compose.material.icons.rounded.ContentCopy
import androidx.compose.material.icons.rounded.Edit
import androidx.compose.material.icons.rounded.ErrorOutline
import androidx.compose.material.icons.rounded.FastForward
import androidx.compose.material.icons.rounded.Info
import androidx.compose.material.icons.rounded.Lightbulb
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.aiagent.app.LiveTool
import com.aiagent.app.data.Attachments
import com.aiagent.app.data.Msg
import com.aiagent.app.ui.theme.AC
import kotlinx.coroutines.delay

@Immutable
sealed interface Turn {
    val key: String

    data class User(val msg: Msg) : Turn { override val key get() = msg.key }
    data class Agent(override val key: String, val steps: List<Msg>, val results: Map<String, Msg>) : Turn
}

fun buildTurns(messages: List<Msg>): List<Turn> {
    val out = mutableListOf<Turn>()
    var steps = mutableListOf<Msg>()
    var results = mutableMapOf<String, Msg>()
    fun flush() {
        if (steps.isNotEmpty() || results.isNotEmpty()) {
            val key = "a-" + (steps.firstOrNull()?.key ?: results.values.first().key)
            out += Turn.Agent(key, steps, results)
        }
        steps = mutableListOf(); results = mutableMapOf()
    }
    for (m in messages) {
        when (m.role) {
            "user" -> { flush(); out += Turn.User(m) }
            "tool" -> m.toolCallId?.let { results[it] = m }
            "assistant" -> steps += m
        }
    }
    flush()
    return out
}

@Composable
fun dataImage(url: String): Bitmap? {
    var bmp by remember(url) { mutableStateOf<Bitmap?>(null) }
    LaunchedEffect(url) { bmp = kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.Default) { Attachments.decodeDataUrl(url) } }
    return bmp
}

@OptIn(ExperimentalFoundationApi::class, ExperimentalLayoutApi::class)
@Composable
fun UserBubble(msg: Msg, canEdit: Boolean, scale: Float, onEdit: (Msg) -> Unit, onImage: (String) -> Unit) {
    val copy = rememberCopy()
    val haptic = LocalHapticFeedback.current
    var menu by remember { mutableStateOf(false) }
    Column(Modifier.fillMaxWidth().padding(start = 48.dp), horizontalAlignment = Alignment.End) {
        if (msg.images.isNotEmpty()) {
            FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp, Alignment.End), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                msg.images.forEach { url ->
                    val b = dataImage(url)
                    Box(Modifier.size(112.dp).clip(RoundedCornerShape(14.dp)).background(AC.Surface2).clickable { onImage(url) }) {
                        if (b != null) Image(b.asImageBitmap(), null, Modifier.size(112.dp), contentScale = ContentScale.Crop)
                    }
                }
            }
            Spacer(Modifier.size(6.dp))
        }
        if (msg.text.isNotBlank()) {
            Box {
                val shape = RoundedCornerShape(topStart = 20.dp, topEnd = 6.dp, bottomStart = 20.dp, bottomEnd = 20.dp)
                Box(
                    Modifier
                        .clip(shape)
                        .background(AC.UserBubble)
                        .border(1.dp, AC.Violet.copy(alpha = 0.22f), shape)
                        .combinedClickable(onClick = {}, onLongClick = { haptic.performHapticFeedback(HapticFeedbackType.LongPress); menu = true })
                        .padding(horizontal = 15.dp, vertical = 11.dp),
                ) {
                    val display = remember(msg.text) { msg.text.let { if (it.length > 6000) it.take(6000) + "…" else it } }
                    Text(display, style = MaterialTheme.typography.bodyLarge.let { it.copy(fontSize = it.fontSize * scale, lineHeight = it.lineHeight * scale) }, color = AC.Text)
                }
                DropdownMenu(menu, onDismissRequest = { menu = false }) {
                    DropdownMenuItem(text = { Text("Копировать") }, leadingIcon = { Icon(Icons.Rounded.ContentCopy, null) }, onClick = {
                        copy(msg.text); menu = false
                    })
                    if (canEdit && msg.id != null) {
                        DropdownMenuItem(text = { Text("Изменить и отправить") }, leadingIcon = { Icon(Icons.Rounded.Edit, null) }, onClick = { menu = false; onEdit(msg) })
                    }
                }
            }
        }
    }
}

@Composable
fun AgentTurnView(
    turn: Turn.Agent,
    liveTools: Map<String, LiveTool>,
    running: Boolean,
    isLast: Boolean,
    showReasoning: Boolean,
    scale: Float,
    onRegenerate: () -> Unit,
    onContinue: () -> Unit,
) {
    val turnLive = running && isLast
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Orb(26.dp, active = turnLive)
            Spacer(Modifier.width(8.dp))
            Text("AI agent", style = MaterialTheme.typography.labelLarge, color = AC.Text)
            val model = turn.steps.lastOrNull { it.meta.model != null }?.meta?.model
            if (model != null) {
                Spacer(Modifier.width(8.dp))
                Text(model.substringAfterLast('/'), style = MaterialTheme.typography.labelSmall, color = AC.TextFaint, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
        turn.steps.forEachIndexed { i, m ->
            val lastStep = i == turn.steps.lastIndex
            if (m.reasoning.isNotBlank() && showReasoning) {
                ReasoningBlock(m.reasoning, live = m.live && m.text.isEmpty() && m.toolCalls.isEmpty())
            }
            if (m.text.isNotBlank()) {
                SelectionContainer { Markdown(m.text, scale = scale) }
            }
            m.toolCalls.forEach { call ->
                ToolCard(call, turn.results[call.id], liveTools[call.id], turnLive)
            }
            m.meta.error?.let { ErrorCard(it) }
            m.meta.notice?.let { NoticeCard(it) }
            if (m.meta.aborted && lastStep && !turnLive) NoticeCard("Ответ остановлен")
        }
        val last = turn.steps.lastOrNull()
        val waiting = turnLive && (last == null || (!last.live && last.toolCalls.all { turn.results.containsKey(it.id) }) ||
            (last.live && last.text.isEmpty() && last.reasoning.isEmpty() && last.toolCalls.isEmpty()))
        if (waiting && liveTools.isEmpty()) ThinkingShimmer(if (turn.steps.isEmpty()) "Думаю…" else "Работаю…")
        if (isLast && !running) TurnActions(turn, onRegenerate, onContinue)
    }
}

@Composable
private fun TurnActions(turn: Turn.Agent, onRegenerate: () -> Unit, onContinue: () -> Unit) {
    val copy = rememberCopy()
    var copied by remember { mutableStateOf(false) }
    LaunchedEffect(copied) { if (copied) { delay(1500); copied = false } }
    val text = turn.steps.joinToString("\n\n") { it.text }.trim()
    val last = turn.steps.lastOrNull()
    val canContinue = last != null && (last.meta.finish == "length" || last.meta.aborted || last.meta.error != null || last.toolCalls.isNotEmpty())
    val usage = turn.steps.mapNotNull { it.meta.usage }.let { u -> if (u.isEmpty()) null else u.sumOf { it.completion } }
    Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.padding(top = 2.dp)) {
        if (text.isNotEmpty()) SmallIconAction(if (copied) Icons.Rounded.Check else Icons.Rounded.ContentCopy, if (copied) "Скопировано" else "Копировать") {
            copy(text); copied = true
        }
        SmallIconAction(Icons.Rounded.Refresh, "Заново", onClick = onRegenerate)
        if (canContinue) SmallIconAction(Icons.Rounded.FastForward, "Продолжить", tint = AC.Violet, onClick = onContinue)
        Spacer(Modifier.weight(1f))
        if (usage != null && usage > 0) Text("$usage ток.", style = MaterialTheme.typography.labelSmall, color = AC.TextFaint)
    }
}

@Composable
fun ReasoningBlock(text: String, live: Boolean) {
    var open by rememberSaveable { mutableStateOf(false) }
    val rot by animateFloatAsState(if (open) 90f else 0f, label = "r")
    val shape = RoundedCornerShape(14.dp)
    Column(Modifier.fillMaxWidth().clip(shape).background(AC.Surface.copy(alpha = 0.6f)).border(1.dp, AC.Stroke, shape).animateContentSize()) {
        Row(Modifier.fillMaxWidth().clickable { open = !open }.padding(horizontal = 12.dp, vertical = 9.dp), verticalAlignment = Alignment.CenterVertically) {
            Icon(Icons.Rounded.Lightbulb, null, Modifier.size(16.dp), tint = AC.Amber)
            Spacer(Modifier.width(8.dp))
            if (live) Box(Modifier.weight(1f)) { ThinkingShimmer("Размышляю…") }
            else Text("Размышления", style = MaterialTheme.typography.labelLarge, color = AC.TextDim, modifier = Modifier.weight(1f))
            Icon(Icons.Rounded.ChevronRight, null, Modifier.size(18.dp).rotate(rot), tint = AC.TextFaint)
        }
        if (!open && live) {
            Text(
                text.takeLast(220).replace('\n', ' '),
                Modifier.padding(start = 36.dp, end = 12.dp, bottom = 10.dp),
                style = MaterialTheme.typography.bodySmall.copy(fontStyle = FontStyle.Italic), color = AC.TextFaint, maxLines = 2, overflow = TextOverflow.Ellipsis,
            )
        }
        AnimatedVisibility(open, enter = expandVertically() + fadeIn(), exit = shrinkVertically() + fadeOut()) {
            SelectionContainer {
                Text(text.trim(), Modifier.padding(start = 12.dp, end = 12.dp, bottom = 12.dp), style = MaterialTheme.typography.bodyMedium.copy(fontStyle = FontStyle.Italic), color = AC.TextDim)
            }
        }
    }
}

@Composable
fun ErrorCard(text: String) {
    val shape = RoundedCornerShape(14.dp)
    Row(
        Modifier.fillMaxWidth().clip(shape).background(AC.Red.copy(alpha = 0.1f)).border(1.dp, AC.Red.copy(alpha = 0.35f), shape).padding(12.dp),
        verticalAlignment = Alignment.Top,
    ) {
        Icon(Icons.Rounded.ErrorOutline, null, Modifier.size(18.dp), tint = AC.Red)
        Spacer(Modifier.width(10.dp))
        SelectionContainer { Text(text, style = MaterialTheme.typography.bodyMedium, color = androidx.compose.ui.graphics.Color(0xFFFECACA)) }
    }
}

@Composable
fun NoticeCard(text: String) {
    Row(Modifier.widthIn(max = 600.dp), verticalAlignment = Alignment.CenterVertically) {
        Icon(Icons.Rounded.Info, null, Modifier.size(15.dp), tint = AC.Amber)
        Spacer(Modifier.width(6.dp))
        Text(text, style = MaterialTheme.typography.bodySmall, color = AC.Amber)
    }
}
