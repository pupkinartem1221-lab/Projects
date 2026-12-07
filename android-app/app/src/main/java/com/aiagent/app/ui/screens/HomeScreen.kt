package com.aiagent.app.ui.screens

import android.content.Intent
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.ArrowUpward
import androidx.compose.material.icons.rounded.AttachFile
import androidx.compose.material.icons.rounded.AutoAwesome
import androidx.compose.material.icons.rounded.Bookmarks
import androidx.compose.material.icons.automirrored.rounded.Chat
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.Delete
import androidx.compose.material.icons.rounded.Description
import androidx.compose.material.icons.rounded.Edit
import androidx.compose.material.icons.rounded.FolderOpen
import androidx.compose.material.icons.rounded.Image
import androidx.compose.material.icons.rounded.KeyboardArrowDown
import androidx.compose.material.icons.rounded.Menu
import androidx.compose.material.icons.rounded.MoreVert
import androidx.compose.material.icons.rounded.PushPin
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material.icons.rounded.Settings
import androidx.compose.material.icons.rounded.Share
import androidx.compose.material.icons.rounded.SmartToy
import androidx.compose.material.icons.rounded.Stop
import androidx.compose.material.icons.rounded.Tune
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DrawerState
import androidx.compose.material3.DrawerValue
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalDrawerSheet
import androidx.compose.material3.ModalNavigationDrawer
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberDrawerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.aiagent.app.MainViewModel
import com.aiagent.app.data.Attachment
import com.aiagent.app.data.Conversation
import com.aiagent.app.data.ConvSettings
import com.aiagent.app.data.Msg
import com.aiagent.app.data.fmtSize
import com.aiagent.app.ui.components.AgentTurnView
import com.aiagent.app.ui.components.ErrorCard
import com.aiagent.app.ui.components.Orb
import com.aiagent.app.ui.components.Pill
import com.aiagent.app.ui.components.Turn
import com.aiagent.app.ui.components.UserBubble
import com.aiagent.app.ui.components.buildTurns
import com.aiagent.app.ui.components.dataImage
import com.aiagent.app.ui.theme.AC
import kotlinx.coroutines.launch
import java.util.Calendar

@Composable
fun HomeScreen(vm: MainViewModel, onOpenFiles: () -> Unit, onOpenMemory: () -> Unit, onOpenSettings: () -> Unit) {
    val drawer = rememberDrawerState(DrawerValue.Closed)
    val scope = rememberCoroutineScope()
    BackHandler(drawer.isOpen) { scope.launch { drawer.close() } }
    ModalNavigationDrawer(
        drawerState = drawer,
        drawerContent = {
            ChatDrawer(
                vm,
                onPick = { id -> vm.openConversation(id); scope.launch { drawer.close() } },
                onNew = { vm.newChat(); scope.launch { drawer.close() } },
                onMemory = { scope.launch { drawer.close() }; onOpenMemory() },
                onSettings = { scope.launch { drawer.close() }; onOpenSettings() },
            )
        },
    ) {
        ChatScreen(vm, drawer, onOpenFiles)
    }
}

// ============================ Список чатов ============================

private fun groupOf(ts: Long): String {
    val now = Calendar.getInstance()
    val c = Calendar.getInstance().apply { timeInMillis = ts }
    val days = ((startOfDay(now) - startOfDay(c)) / 86_400_000L).toInt()
    return when {
        days <= 0 -> "Сегодня"
        days == 1 -> "Вчера"
        days < 7 -> "Последние 7 дней"
        days < 30 -> "Последние 30 дней"
        else -> "Ранее"
    }
}

private fun startOfDay(c: Calendar): Long = (c.clone() as Calendar).apply {
    set(Calendar.HOUR_OF_DAY, 0); set(Calendar.MINUTE, 0); set(Calendar.SECOND, 0); set(Calendar.MILLISECOND, 0)
}.timeInMillis

@Composable
private fun ChatDrawer(vm: MainViewModel, onPick: (String) -> Unit, onNew: () -> Unit, onMemory: () -> Unit, onSettings: () -> Unit) {
    val list by vm.conversations.collectAsState()
    val q by vm.query.collectAsState()
    val chat by vm.chat.collectAsState()
    val loading by vm.listLoading.collectAsState()
    val offline by vm.conn.offline.collectAsState()
    var menuFor by remember { mutableStateOf<Conversation?>(null) }
    var renameFor by remember { mutableStateOf<Conversation?>(null) }
    var deleteFor by remember { mutableStateOf<Conversation?>(null) }

    ModalDrawerSheet(drawerContainerColor = AC.Surface, drawerShape = RoundedCornerShape(topEnd = 28.dp, bottomEnd = 28.dp), windowInsets = WindowInsets(0)) {
        Column(Modifier.fillMaxSize().statusBarsPadding().navigationBarsPadding()) {
            Row(Modifier.padding(start = 20.dp, end = 12.dp, top = 16.dp, bottom = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                Orb(34.dp, active = false)
                Spacer(Modifier.width(10.dp))
                Text("AI agent", style = MaterialTheme.typography.titleLarge.copy(brush = AC.AccentWide))
            }
            Box(
                Modifier.padding(horizontal = 16.dp, vertical = 8.dp).fillMaxWidth().height(48.dp).clip(RoundedCornerShape(14.dp))
                    .background(AC.Accent).clickable(onClick = onNew),
                contentAlignment = Alignment.Center,
            ) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Icon(Icons.Rounded.Add, null, tint = Color(0xFF14102B))
                    Spacer(Modifier.width(6.dp))
                    Text("Новый чат", style = MaterialTheme.typography.labelLarge, color = Color(0xFF14102B))
                }
            }
            SearchField(q, { vm.query.value = it }, Modifier.padding(horizontal = 16.dp, vertical = 6.dp))
            val pinned = list.filter { it.pinned }
            val rest = list.filterNot { it.pinned }
            LazyColumn(Modifier.weight(1f), contentPadding = PaddingValues(horizontal = 10.dp, vertical = 4.dp)) {
                if (list.isEmpty()) {
                    item {
                        Text(
                            if (loading) "Загрузка…" else if (q.isNotBlank()) "Ничего не найдено" else "Чатов пока нет.\nНачните новый — он появится здесь.",
                            Modifier.fillMaxWidth().padding(28.dp), color = AC.TextFaint, textAlign = TextAlign.Center, style = MaterialTheme.typography.bodyMedium,
                        )
                    }
                }
                if (pinned.isNotEmpty()) {
                    item(key = "h-pinned") { GroupHeader("Закреплённые") }
                    items(pinned, key = { "p" + it.id }) { c -> ConvRow(c, c.id == chat.conv?.id, { onPick(c.id) }, { menuFor = c }) }
                }
                var lastGroup = ""
                rest.forEach { c ->
                    val g = groupOf(c.updatedAt)
                    if (g != lastGroup) { lastGroup = g; val gg = g; item(key = "h-$gg") { GroupHeader(gg) } }
                    item(key = c.id) { ConvRow(c, c.id == chat.conv?.id, { onPick(c.id) }, { menuFor = c }) }
                }
            }
            HorizontalDivider(color = AC.Stroke)
            DrawerAction(Icons.Rounded.Bookmarks, "Память агента", onMemory)
            DrawerAction(Icons.Rounded.Settings, "Настройки", onSettings) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    com.aiagent.app.ui.components.Dot(if (offline) AC.Amber else AC.Green, 7.dp)
                    Spacer(Modifier.width(6.dp))
                    Text(if (offline) "переподключение" else "онлайн", style = MaterialTheme.typography.labelSmall, color = AC.TextFaint)
                }
            }
            Spacer(Modifier.height(6.dp))
        }
    }

    menuFor?.let { c ->
        ConvMenuDialog(c, onDismiss = { menuFor = null }, onPin = { vm.pin(c.id, !c.pinned) }, onRename = { renameFor = c }, onDelete = { deleteFor = c })
    }
    renameFor?.let { c ->
        TextInputDialog("Переименовать чат", c.title, "Название", onDismiss = { renameFor = null }) { vm.rename(c.id, it) }
    }
    deleteFor?.let { c ->
        ConfirmDialog("Удалить чат?", "«${c.title}» и файлы его песочницы будут удалены без возможности восстановления.", "Удалить", onDismiss = { deleteFor = null }) { vm.delete(c.id) }
    }
}

@Composable
fun SearchField(value: String, onChange: (String) -> Unit, modifier: Modifier = Modifier, placeholder: String = "Поиск по чатам") {
    val shape = RoundedCornerShape(14.dp)
    Row(
        modifier.fillMaxWidth().height(44.dp).clip(shape).background(AC.Surface2).border(1.dp, AC.Stroke, shape).padding(horizontal = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(Icons.Rounded.Search, null, Modifier.size(18.dp), tint = AC.TextFaint)
        Spacer(Modifier.width(8.dp))
        Box(Modifier.weight(1f)) {
            if (value.isEmpty()) Text(placeholder, color = AC.TextFaint, style = MaterialTheme.typography.bodyMedium)
            BasicTextField(
                value, onChange, singleLine = true,
                textStyle = MaterialTheme.typography.bodyMedium.copy(color = AC.Text),
                cursorBrush = SolidColor(AC.Violet), modifier = Modifier.fillMaxWidth(),
            )
        }
        if (value.isNotEmpty()) Icon(Icons.Rounded.Close, "Очистить", Modifier.size(18.dp).clickable { onChange("") }, tint = AC.TextDim)
    }
}

@Composable
private fun GroupHeader(t: String) {
    Text(t, Modifier.padding(start = 12.dp, top = 14.dp, bottom = 6.dp), style = MaterialTheme.typography.labelSmall, color = AC.TextFaint)
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun ConvRow(c: Conversation, selected: Boolean, onClick: () -> Unit, onLong: () -> Unit) {
    val haptic = LocalHapticFeedback.current
    val bg by animateColorAsState(if (selected) AC.Violet.copy(alpha = 0.14f) else Color.Transparent, label = "bg")
    Row(
        Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(bg)
            .combinedClickable(onClick = onClick, onLongClick = { haptic.performHapticFeedback(HapticFeedbackType.LongPress); onLong() })
            .padding(horizontal = 12.dp, vertical = 11.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(if (c.mode == "agent") Icons.Rounded.SmartToy else Icons.AutoMirrored.Rounded.Chat, null, Modifier.size(17.dp), tint = if (selected) AC.Violet else AC.TextFaint)
        Spacer(Modifier.width(10.dp))
        Text(c.title.ifBlank { "Новый чат" }, Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium, color = if (selected) AC.Text else AC.TextDim, maxLines = 1, overflow = TextOverflow.Ellipsis)
        if (c.running) {
            Spacer(Modifier.width(8.dp))
            CircularProgressIndicator(Modifier.size(13.dp), color = AC.Blue, strokeWidth = 1.6.dp)
        } else if (c.pinned) {
            Spacer(Modifier.width(8.dp))
            Icon(Icons.Rounded.PushPin, null, Modifier.size(14.dp).rotate(45f), tint = AC.TextFaint)
        }
    }
}

@Composable
private fun DrawerAction(icon: androidx.compose.ui.graphics.vector.ImageVector, text: String, onClick: () -> Unit, trailing: @Composable (() -> Unit)? = null) {
    Row(
        Modifier.fillMaxWidth().padding(horizontal = 10.dp).clip(RoundedCornerShape(12.dp)).clickable(onClick = onClick).padding(horizontal = 12.dp, vertical = 13.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(icon, null, Modifier.size(20.dp), tint = AC.TextDim)
        Spacer(Modifier.width(12.dp))
        Text(text, Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium, color = AC.Text)
        trailing?.invoke()
    }
}

@Composable
private fun ConvMenuDialog(c: Conversation, onDismiss: () -> Unit, onPin: () -> Unit, onRename: () -> Unit, onDelete: () -> Unit) {
    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = AC.Surface2,
        title = { Text(c.title.ifBlank { "Чат" }, maxLines = 2, overflow = TextOverflow.Ellipsis) },
        text = {
            Column {
                MenuLine(Icons.Rounded.PushPin, if (c.pinned) "Открепить" else "Закрепить") { onPin(); onDismiss() }
                MenuLine(Icons.Rounded.Edit, "Переименовать") { onRename(); onDismiss() }
                MenuLine(Icons.Rounded.Delete, "Удалить", AC.Red) { onDelete(); onDismiss() }
            }
        },
        confirmButton = { TextButton(onClick = onDismiss) { Text("Закрыть") } },
    )
}

@Composable
private fun MenuLine(icon: androidx.compose.ui.graphics.vector.ImageVector, text: String, tint: Color = AC.Text, onClick: () -> Unit) {
    Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).clickable(onClick = onClick).padding(vertical = 13.dp, horizontal = 6.dp), verticalAlignment = Alignment.CenterVertically) {
        Icon(icon, null, Modifier.size(20.dp), tint = tint)
        Spacer(Modifier.width(14.dp))
        Text(text, color = tint, style = MaterialTheme.typography.bodyLarge)
    }
}

@Composable
fun TextInputDialog(title: String, initial: String, label: String, confirm: String = "Сохранить", multiline: Boolean = false, onDismiss: () -> Unit, onConfirm: (String) -> Unit) {
    var v by remember { mutableStateOf(initial) }
    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = AC.Surface2,
        title = { Text(title) },
        text = {
            OutlinedTextField(
                v, { v = it }, label = { Text(label) }, singleLine = !multiline, maxLines = if (multiline) 12 else 1,
                colors = fieldColors(), shape = RoundedCornerShape(14.dp), modifier = Modifier.fillMaxWidth().then(if (multiline) Modifier.heightIn(min = 140.dp) else Modifier),
            )
        },
        confirmButton = { TextButton(onClick = { if (v.isNotBlank()) { onConfirm(v.trim()); onDismiss() } }, enabled = v.isNotBlank()) { Text(confirm) } },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Отмена", color = AC.TextDim) } },
    )
}

@Composable
fun ConfirmDialog(title: String, text: String, confirm: String, onDismiss: () -> Unit, onConfirm: () -> Unit) {
    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = AC.Surface2,
        title = { Text(title) },
        text = { Text(text, color = AC.TextDim) },
        confirmButton = { TextButton(onClick = { onConfirm(); onDismiss() }) { Text(confirm, color = AC.Red) } },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Отмена", color = AC.TextDim) } },
    )
}

// ============================ Экран чата ============================

@Composable
private fun ChatScreen(vm: MainViewModel, drawer: DrawerState, onOpenFiles: () -> Unit) {
    val scope = rememberCoroutineScope()
    val ctx = LocalContext.current
    val chat by vm.chat.collectAsState()
    val offline by vm.conn.offline.collectAsState()
    val models by vm.models.collectAsState()
    val newMode by vm.newMode.collectAsState()
    val newModel by vm.newModel.collectAsState()
    val defaults by vm.defaults.collectAsState()
    val ui by vm.prefs.ui.collectAsState()
    val conv = chat.conv
    val mode = conv?.mode ?: newMode
    val model = conv?.model ?: newModel.ifBlank { defaults.model }

    var settingsOpen by remember { mutableStateOf(false) }
    var pickerOpen by remember { mutableStateOf(false) }
    var menu by remember { mutableStateOf(false) }
    var editing by remember { mutableStateOf<Msg?>(null) }
    var viewImage by remember { mutableStateOf<String?>(null) }
    var renaming by remember { mutableStateOf(false) }
    var deleting by remember { mutableStateOf(false) }

    Column(Modifier.fillMaxSize().background(AC.Bg)) {
        // ---- Верхняя панель ----
        Row(
            Modifier.fillMaxWidth().statusBarsPadding().padding(horizontal = 4.dp, vertical = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            IconButton(onClick = { scope.launch { drawer.open() } }) { Icon(Icons.Rounded.Menu, "Меню", tint = AC.Text) }
            Column(Modifier.weight(1f).clip(RoundedCornerShape(10.dp)).clickable { settingsOpen = true }.padding(horizontal = 6.dp, vertical = 2.dp)) {
                Text(conv?.title?.ifBlank { null } ?: "Новый чат", style = MaterialTheme.typography.titleMedium, color = AC.Text, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        (if (mode == "agent") "Агент" else "Чат") + " · " + model.substringAfter('/').ifBlank { "модель по умолчанию" },
                        style = MaterialTheme.typography.labelSmall, color = AC.TextFaint, maxLines = 1, overflow = TextOverflow.Ellipsis,
                    )
                    Icon(Icons.Rounded.KeyboardArrowDown, null, Modifier.size(14.dp), tint = AC.TextFaint)
                }
            }
            if (conv != null && mode == "agent") IconButton(onClick = onOpenFiles) { Icon(Icons.Rounded.FolderOpen, "Файлы", tint = AC.TextDim) }
            Box {
                IconButton(onClick = { menu = true }) { Icon(Icons.Rounded.MoreVert, "Ещё", tint = AC.TextDim) }
                DropdownMenu(menu, onDismissRequest = { menu = false }, containerColor = AC.Surface2) {
                    DropdownMenuItem(text = { Text("Новый чат") }, leadingIcon = { Icon(Icons.Rounded.Add, null) }, onClick = { menu = false; vm.newChat() })
                    DropdownMenuItem(text = { Text("Настройки чата") }, leadingIcon = { Icon(Icons.Rounded.Tune, null) }, onClick = { menu = false; settingsOpen = true })
                    if (conv != null) {
                        DropdownMenuItem(text = { Text("Поделиться (Markdown)") }, leadingIcon = { Icon(Icons.Rounded.Share, null) }, onClick = {
                            menu = false
                            scope.launch {
                                vm.exportMarkdown()?.let { md ->
                                    val i = Intent(Intent.ACTION_SEND).apply { type = "text/plain"; putExtra(Intent.EXTRA_TEXT, md); putExtra(Intent.EXTRA_SUBJECT, conv.title) }
                                    ctx.startActivity(Intent.createChooser(i, "Поделиться чатом"))
                                }
                            }
                        })
                        DropdownMenuItem(text = { Text(if (conv.pinned) "Открепить" else "Закрепить") }, leadingIcon = { Icon(Icons.Rounded.PushPin, null) }, onClick = { menu = false; vm.pin(conv.id, !conv.pinned) })
                        DropdownMenuItem(text = { Text("Переименовать") }, leadingIcon = { Icon(Icons.Rounded.Edit, null) }, onClick = { menu = false; renaming = true })
                        DropdownMenuItem(text = { Text("Удалить", color = AC.Red) }, leadingIcon = { Icon(Icons.Rounded.Delete, null, tint = AC.Red) }, onClick = { menu = false; deleting = true })
                    }
                }
            }
        }
        AnimatedVisibility(offline, enter = expandVertically() + fadeIn(), exit = shrinkVertically() + fadeOut()) {
            Row(
                Modifier.fillMaxWidth().background(AC.Amber.copy(alpha = 0.12f)).padding(horizontal = 16.dp, vertical = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                CircularProgressIndicator(Modifier.size(14.dp), color = AC.Amber, strokeWidth = 1.8.dp)
                Spacer(Modifier.width(10.dp))
                Text("Сервер перезапускается или недоступен — переподключаюсь…", style = MaterialTheme.typography.labelMedium, color = AC.Amber)
            }
        }

        // ---- Лента ----
        Box(Modifier.weight(1f).fillMaxWidth()) {
            val turns = remember(chat.messages) { buildTurns(chat.messages) }
            when {
                chat.loading && chat.messages.isEmpty() -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { Orb(72.dp) }
                chat.error != null && chat.messages.isEmpty() -> Column(Modifier.fillMaxSize().padding(24.dp), verticalArrangement = Arrangement.Center, horizontalAlignment = Alignment.CenterHorizontally) {
                    ErrorCard(chat.error ?: "")
                    Spacer(Modifier.height(12.dp))
                    TextButton(onClick = { vm.retryLoad() }) { Text("Повторить") }
                }
                turns.isEmpty() -> EmptyChat(mode, onMode = vm::setMode, onSuggestion = { vm.draft.value = it })
                else -> Thread(vm, turns, chat.running, ui.showReasoning, ui.textScale, onEdit = { editing = it }, onImage = { viewImage = it })
            }
        }

        // ---- Поле ввода ----
        Composer(vm, mode, model, onPickModel = { pickerOpen = true }, onModeToggle = { vm.setMode(if (mode == "agent") "chat" else "agent") })
    }

    if (settingsOpen) {
        ChatSettingsSheet(
            mode, model, conv?.settings ?: defaults.settings, models,
            onMode = vm::setMode, onModel = vm::setModel,
            onSave = { s: ConvSettings -> if (conv != null) vm.setConvSettings(s) else vm.saveDefaults(defaults.copy(settings = s)) },
            onDismiss = { settingsOpen = false },
        )
    }
    if (pickerOpen) ModelPickerSheet(models, model, vm::setModel) { pickerOpen = false }
    editing?.let { m ->
        TextInputDialog("Изменить сообщение", m.text, "Сообщение", confirm = "Отправить", multiline = true, onDismiss = { editing = null }) { vm.edit(m, it) }
    }
    if (renaming && conv != null) TextInputDialog("Переименовать чат", conv.title, "Название", onDismiss = { renaming = false }) { vm.rename(conv.id, it) }
    if (deleting && conv != null) ConfirmDialog("Удалить чат?", "«${conv.title}» и файлы его песочницы будут удалены без возможности восстановления.", "Удалить", onDismiss = { deleting = false }) { vm.delete(conv.id) }
    viewImage?.let { url -> ImageViewer(url) { viewImage = null } }
}

@Composable
private fun Thread(
    vm: MainViewModel,
    turns: List<Turn>,
    running: Boolean,
    showReasoning: Boolean,
    scale: Float,
    onEdit: (Msg) -> Unit,
    onImage: (String) -> Unit,
) {
    val state = rememberLazyListState()
    val scope = rememberCoroutineScope()
    val reversed = remember(turns) { turns.asReversed() }
    val lastUserKey = remember(turns) { turns.lastOrNull { it is Turn.User }?.key }
    // Новое сообщение пользователя — прокручиваем к низу.
    LaunchedEffect(lastUserKey) { if (state.firstVisibleItemIndex > 0) state.animateScrollToItem(0) }
    val showDown by remember { derivedStateOf { state.firstVisibleItemIndex > 0 || state.firstVisibleItemScrollOffset > 400 } }
    val chat by vm.chat.collectAsState()
    Box(Modifier.fillMaxSize()) {
        LazyColumn(
            state = state,
            reverseLayout = true,
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 12.dp, bottom = 16.dp),
            verticalArrangement = Arrangement.spacedBy(18.dp, Alignment.Bottom),
        ) {
            items(reversed, key = { it.key }, contentType = { if (it is Turn.User) 0 else 1 }) { t ->
                Box(Modifier.fillMaxWidth().widthIn(max = 820.dp)) {
                    when (t) {
                        is Turn.User -> UserBubble(t.msg, canEdit = !running, scale = scale, onEdit = onEdit, onImage = onImage)
                        is Turn.Agent -> AgentTurnView(
                            t, chat.liveTools, running, isLast = t === turns.last(), showReasoning = showReasoning, scale = scale,
                            onRegenerate = vm::regenerate, onContinue = vm::continueRun,
                        )
                    }
                }
            }
            if (running && turns.lastOrNull() is Turn.User) {
                item(key = "pending") {
                    AgentTurnView(Turn.Agent("pending", emptyList(), emptyMap()), emptyMap(), true, true, showReasoning, scale, {}, {})
                }
            }
        }
        androidx.compose.animation.AnimatedVisibility(
            showDown, Modifier.align(Alignment.BottomCenter).padding(bottom = 10.dp),
            enter = scaleIn() + fadeIn(), exit = scaleOut() + fadeOut(),
        ) {
            Box(
                Modifier.size(40.dp).clip(CircleShape).background(AC.Surface3).border(1.dp, AC.StrokeStrong, CircleShape)
                    .clickable { scope.launch { state.animateScrollToItem(0) } },
                contentAlignment = Alignment.Center,
            ) { Icon(Icons.Rounded.KeyboardArrowDown, "Вниз", tint = AC.Text) }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun EmptyChat(mode: String, onMode: (String) -> Unit, onSuggestion: (String) -> Unit) {
    val suggestions = if (mode == "agent") listOf(
        "Напиши и запусти Python-скрипт, который строит график курса BTC за месяц",
        "Создай сайт-портфолио на HTML/CSS и упакуй в архив",
        "Проанализируй загруженный CSV и сделай выводы с графиками",
        "Запусти 3 субагентов: исследуйте плюсы и минусы Rust, Go и Kotlin",
    ) else listOf(
        "Объясни квантовую запутанность простыми словами",
        "Составь план изучения английского на 3 месяца",
        "Придумай 10 идей для стартапа в сфере ИИ",
        "Помоги написать вежливое письмо о переносе встречи",
    )
    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 20.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        Spacer(Modifier.height(24.dp))
        Orb(108.dp)
        Spacer(Modifier.height(18.dp))
        Text("Чем могу помочь?", style = MaterialTheme.typography.headlineMedium, color = AC.Text, textAlign = TextAlign.Center)
        Spacer(Modifier.height(6.dp))
        Text(modeHint(mode), style = MaterialTheme.typography.bodyMedium, color = AC.TextDim, textAlign = TextAlign.Center, modifier = Modifier.widthIn(max = 460.dp))
        Spacer(Modifier.height(18.dp))
        ModeSwitch(mode, onMode, Modifier.widthIn(max = 320.dp).fillMaxWidth())
        Spacer(Modifier.height(20.dp))
        Column(Modifier.widthIn(max = 520.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            suggestions.forEach { s ->
                val shape = RoundedCornerShape(16.dp)
                Row(
                    Modifier.fillMaxWidth().clip(shape).background(AC.Surface).border(1.dp, AC.Stroke, shape).clickable { onSuggestion(s) }.padding(14.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Icon(Icons.Rounded.AutoAwesome, null, Modifier.size(18.dp), tint = AC.Violet)
                    Spacer(Modifier.width(12.dp))
                    Text(s, style = MaterialTheme.typography.bodyMedium, color = AC.TextDim)
                }
            }
        }
        Spacer(Modifier.height(24.dp))
    }
}

@Composable
private fun Composer(vm: MainViewModel, mode: String, model: String, onPickModel: () -> Unit, onModeToggle: () -> Unit) {
    val text by vm.draft.collectAsState()
    val atts by vm.attachments.collectAsState()
    val preparing by vm.preparing.collectAsState()
    val chat by vm.chat.collectAsState()
    val ui by vm.prefs.ui.collectAsState()
    val haptic = LocalHapticFeedback.current
    var attachMenu by remember { mutableStateOf(false) }
    val pickImages = rememberLauncherForActivityResult(ActivityResultContracts.PickMultipleVisualMedia(8)) { if (it.isNotEmpty()) vm.addAttachments(it) }
    val pickFiles = rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { if (it.isNotEmpty()) vm.addAttachments(it) }
    val canSend = (text.isNotBlank() || atts.isNotEmpty()) && preparing == 0 && !chat.sending
    val shape = RoundedCornerShape(26.dp)

    Column(Modifier.fillMaxWidth().navigationBarsPadding().imePadding().padding(start = 10.dp, end = 10.dp, bottom = 8.dp, top = 4.dp)) {
        Column(
            Modifier.fillMaxWidth().clip(shape).background(AC.Surface).border(1.dp, if (text.isNotEmpty()) AC.Violet.copy(alpha = 0.35f) else AC.StrokeStrong, shape),
        ) {
            if (atts.isNotEmpty() || preparing > 0) {
                Row(Modifier.horizontalScroll(rememberScrollState()).padding(start = 10.dp, end = 10.dp, top = 10.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    atts.forEach { a -> AttachmentChip(a) { vm.removeAttachment(a.id) } }
                    if (preparing > 0) Box(Modifier.size(56.dp).clip(RoundedCornerShape(12.dp)).background(AC.Surface2), contentAlignment = Alignment.Center) {
                        CircularProgressIndicator(Modifier.size(20.dp), color = AC.Violet, strokeWidth = 2.dp)
                    }
                }
            }
            Box(Modifier.fillMaxWidth().padding(start = 18.dp, end = 18.dp, top = 14.dp, bottom = 4.dp)) {
                if (text.isEmpty()) Text(if (mode == "agent") "Поставьте задачу агенту…" else "Напишите сообщение…", color = AC.TextFaint, style = MaterialTheme.typography.bodyLarge)
                BasicTextField(
                    value = text,
                    onValueChange = { vm.draft.value = it },
                    textStyle = MaterialTheme.typography.bodyLarge.copy(color = AC.Text),
                    cursorBrush = SolidColor(AC.Violet),
                    maxLines = 8,
                    keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences, imeAction = if (ui.enterToSend) ImeAction.Send else ImeAction.Default),
                    keyboardActions = KeyboardActions(onSend = { if (canSend) { haptic.performHapticFeedback(HapticFeedbackType.LongPress); vm.send() } }),
                    modifier = Modifier.fillMaxWidth().heightIn(min = 26.dp),
                )
            }
            Row(Modifier.fillMaxWidth().padding(start = 6.dp, end = 8.dp, bottom = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                Box {
                    IconButton(onClick = { attachMenu = true }) { Icon(Icons.Rounded.Add, "Прикрепить", tint = AC.TextDim) }
                    DropdownMenu(attachMenu, onDismissRequest = { attachMenu = false }, containerColor = AC.Surface2) {
                        DropdownMenuItem(text = { Text("Фото и изображения") }, leadingIcon = { Icon(Icons.Rounded.Image, null) }, onClick = {
                            attachMenu = false
                            pickImages.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))
                        })
                        DropdownMenuItem(text = { Text("Файлы") }, leadingIcon = { Icon(Icons.Rounded.AttachFile, null) }, onClick = {
                            attachMenu = false
                            pickFiles.launch(arrayOf("*/*"))
                        })
                    }
                }
                Pill(if (mode == "agent") "Агент" else "Чат", icon = if (mode == "agent") Icons.Rounded.SmartToy else Icons.AutoMirrored.Rounded.Chat, selected = mode == "agent", onClick = onModeToggle)
                Spacer(Modifier.width(6.dp))
                Pill(model.substringAfter('/').ifBlank { "Модель" }.let { if (it.length > 18) it.take(17) + "…" else it }, icon = Icons.Rounded.AutoAwesome, onClick = onPickModel)
                Spacer(Modifier.weight(1f))
                SendButton(running = chat.running, enabled = canSend, sending = chat.sending, onSend = { haptic.performHapticFeedback(HapticFeedbackType.LongPress); vm.send() }, onStop = { haptic.performHapticFeedback(HapticFeedbackType.LongPress); vm.stop() })
            }
        }
    }
}

@Composable
private fun SendButton(running: Boolean, enabled: Boolean, sending: Boolean, onSend: () -> Unit, onStop: () -> Unit) {
    val scale by animateFloatAsState(if (enabled || running) 1f else 0.92f, label = "s")
    Box(
        Modifier.size((42 * scale).dp).clip(CircleShape)
            .background(if (running) SolidColor(AC.Text) else if (enabled) AC.Accent else SolidColor(AC.Surface3))
            .clickable(enabled = running || enabled) { if (running) onStop() else onSend() },
        contentAlignment = Alignment.Center,
    ) {
        when {
            sending -> CircularProgressIndicator(Modifier.size(18.dp), color = Color(0xFF14102B), strokeWidth = 2.dp)
            running -> Icon(Icons.Rounded.Stop, "Остановить", tint = AC.Bg)
            else -> Icon(Icons.Rounded.ArrowUpward, "Отправить", tint = if (enabled) Color(0xFF14102B) else AC.TextFaint)
        }
    }
}

@Composable
private fun AttachmentChip(a: Attachment, onRemove: () -> Unit) {
    Box {
        if (a.isImage && a.thumb != null) {
            Image(a.thumb.asImageBitmap(), a.name, Modifier.size(56.dp).clip(RoundedCornerShape(12.dp)), contentScale = ContentScale.Crop)
        } else {
            Row(
                Modifier.height(56.dp).widthIn(max = 220.dp).clip(RoundedCornerShape(12.dp)).background(AC.Surface2).padding(horizontal = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Icon(Icons.Rounded.Description, null, Modifier.size(22.dp), tint = AC.Blue)
                Spacer(Modifier.width(8.dp))
                Column(Modifier.padding(end = 14.dp)) {
                    Text(a.name, style = MaterialTheme.typography.labelMedium, color = AC.Text, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Text(fmtSize(a.size), style = MaterialTheme.typography.labelSmall, color = AC.TextFaint)
                }
            }
        }
        Box(
            Modifier.align(Alignment.TopEnd).padding(2.dp).size(20.dp).clip(CircleShape).background(Color(0xCC000000)).clickable(onClick = onRemove),
            contentAlignment = Alignment.Center,
        ) { Icon(Icons.Rounded.Close, "Убрать", Modifier.size(13.dp), tint = Color.White) }
    }
}

@Composable
fun ImageViewer(url: String, onDismiss: () -> Unit) {
    Dialog(onDismissRequest = onDismiss, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Box(Modifier.fillMaxSize().background(Color(0xF2000000)).clickable(onClick = onDismiss), contentAlignment = Alignment.Center) {
            val bmp = dataImage(url)
            if (bmp != null) Image(bmp.asImageBitmap(), null, Modifier.fillMaxWidth().padding(12.dp), contentScale = ContentScale.Fit)
            else CircularProgressIndicator(color = AC.Violet)
            IconButton(onClick = onDismiss, modifier = Modifier.align(Alignment.TopEnd).statusBarsPadding().padding(8.dp)) {
                Icon(Icons.Rounded.Close, "Закрыть", tint = Color.White)
            }
        }
    }
}
