package com.aiagent.app.ui.screens

import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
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
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.rounded.Archive
import androidx.compose.material.icons.rounded.ChevronRight
import androidx.compose.material.icons.rounded.CreateNewFolder
import androidx.compose.material.icons.rounded.Delete
import androidx.compose.material.icons.rounded.Description
import androidx.compose.material.icons.rounded.Download
import androidx.compose.material.icons.rounded.Folder
import androidx.compose.material.icons.rounded.Image
import androidx.compose.material.icons.automirrored.rounded.InsertDriveFile
import androidx.compose.material.icons.rounded.Link
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.UploadFile
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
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
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.aiagent.app.MainViewModel
import com.aiagent.app.data.FileItem
import com.aiagent.app.data.FilePreview
import com.aiagent.app.data.fmtSize
import com.aiagent.app.ui.components.CodeBlock
import com.aiagent.app.ui.components.ErrorCard
import com.aiagent.app.ui.components.IconBubble
import com.aiagent.app.ui.components.Markdown
import com.aiagent.app.ui.components.dataImage
import com.aiagent.app.ui.theme.AC

private val IMG = Regex("\\.(png|jpe?g|gif|webp|bmp|svg)$", RegexOption.IGNORE_CASE)
private val CODE = Regex("\\.(py|js|mjs|ts|tsx|jsx|kt|java|go|rs|c|h|cpp|sh|json|ya?ml|toml|html?|css|sql|rb|php|md|txt|csv|log)$", RegexOption.IGNORE_CASE)

@Composable
fun ScreenHeader(title: String, subtitle: String? = null, onBack: () -> Unit, actions: @Composable () -> Unit = {}) {
    Row(Modifier.fillMaxWidth().statusBarsPadding().padding(horizontal = 4.dp, vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
        IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Rounded.ArrowBack, "Назад", tint = AC.Text) }
        Column(Modifier.weight(1f).padding(start = 4.dp)) {
            Text(title, style = MaterialTheme.typography.titleLarge, color = AC.Text, maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (subtitle != null) Text(subtitle, style = MaterialTheme.typography.labelSmall, color = AC.TextFaint, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        actions()
    }
}

@Composable
fun FilesScreen(vm: MainViewModel, onBack: () -> Unit) {
    val st by vm.files.collectAsState()
    val chat by vm.chat.collectAsState()
    var preview by remember { mutableStateOf<FileItem?>(null) }
    var actionsFor by remember { mutableStateOf<FileItem?>(null) }
    var mkdir by remember { mutableStateOf(false) }
    var deleteFor by remember { mutableStateOf<FileItem?>(null) }
    val upload = rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { if (it.isNotEmpty()) vm.uploadFiles(it) }

    LaunchedEffect(chat.conv?.id) { if (chat.conv != null) vm.openDir(if (st.convId == chat.conv?.id) st.dir else "/workspace") }
    val atRoot = st.dir == "/workspace" || st.dir == "/"
    BackHandler { if (!atRoot) vm.openDir(st.dir.substringBeforeLast('/').ifEmpty { "/workspace" }) else onBack() }

    Column(Modifier.fillMaxSize().background(AC.Bg)) {
        ScreenHeader("Файлы", chat.conv?.title, onBack) {
            IconButton(onClick = { vm.refreshFiles() }) { Icon(Icons.Rounded.Refresh, "Обновить", tint = AC.TextDim) }
            IconButton(onClick = { vm.download(st.dir, true) }) { Icon(Icons.Rounded.Archive, "Скачать папку", tint = AC.TextDim) }
        }
        // Хлебные крошки
        val parts = st.dir.removePrefix("/").split('/').filter { it.isNotEmpty() }
        Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = 16.dp, vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
            parts.forEachIndexed { i, p ->
                val path = "/" + parts.take(i + 1).joinToString("/")
                Text(
                    p, Modifier.clip(RoundedCornerShape(8.dp)).clickable { vm.openDir(path) }.padding(horizontal = 6.dp, vertical = 4.dp),
                    style = MaterialTheme.typography.labelLarge, color = if (i == parts.lastIndex) AC.Text else AC.Violet,
                )
                if (i < parts.lastIndex) Icon(Icons.Rounded.ChevronRight, null, Modifier.size(16.dp), tint = AC.TextFaint)
            }
        }
        if (st.loading || st.busy != null) LinearProgressIndicator(Modifier.fillMaxWidth().height(2.dp), color = AC.Violet, trackColor = AC.Surface2)
        else Spacer(Modifier.height(2.dp))
        st.busy?.let { Text(it, Modifier.padding(horizontal = 20.dp, vertical = 4.dp), style = MaterialTheme.typography.labelMedium, color = AC.TextDim) }

        Box(Modifier.weight(1f)) {
            val items = st.list?.items.orEmpty().sortedWith(compareBy<FileItem>({ it.type != "dir" }, { it.name.lowercase() }))
            when {
                st.error != null && st.list == null -> Column(Modifier.padding(20.dp)) { ErrorCard(st.error ?: "") }
                items.isEmpty() && !st.loading -> Column(Modifier.fillMaxSize().padding(32.dp), verticalArrangement = Arrangement.Center, horizontalAlignment = Alignment.CenterHorizontally) {
                    IconBubble(Icons.Rounded.Folder, AC.Violet, size = 64.dp)
                    Spacer(Modifier.height(14.dp))
                    Text("Папка пуста", style = MaterialTheme.typography.titleMedium, color = AC.Text)
                    Text("Здесь появятся файлы, которые создаст агент, и ваши загрузки.", style = MaterialTheme.typography.bodyMedium, color = AC.TextDim, textAlign = TextAlign.Center)
                }
                else -> LazyColumn(contentPadding = PaddingValues(horizontal = 10.dp, vertical = 6.dp)) {
                    items(items, key = { it.path }) { f ->
                        FileRow(f, onClick = { if (f.type == "dir") vm.openDir(f.path) else preview = f }, onLong = { actionsFor = f })
                    }
                    if (st.list?.truncated == true) item { Text("Показаны не все файлы", Modifier.padding(16.dp), color = AC.TextFaint) }
                }
            }
        }
        Row(Modifier.fillMaxWidth().navigationBarsPadding().padding(12.dp), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            BottomAction(Icons.Rounded.UploadFile, "Загрузить", Modifier.weight(1f)) { upload.launch(arrayOf("*/*")) }
            BottomAction(Icons.Rounded.CreateNewFolder, "Папка", Modifier.weight(1f)) { mkdir = true }
        }
    }

    preview?.let { f -> FilePreviewDialog(vm, f, onDismiss = { preview = null }) }
    actionsFor?.let { f ->
        AlertDialog(
            onDismissRequest = { actionsFor = null },
            containerColor = AC.Surface2,
            title = { Text(f.name, maxLines = 2, overflow = TextOverflow.Ellipsis) },
            text = {
                Column {
                    SettingRow(Icons.Rounded.Download, if (f.type == "dir") "Скачать архивом" else "Скачать", tint = AC.Blue, onClick = { vm.download(f.path, f.type == "dir"); actionsFor = null })
                    SettingRow(Icons.Rounded.Delete, "Удалить", tint = AC.Red, onClick = { deleteFor = f; actionsFor = null })
                }
            },
            confirmButton = { TextButton(onClick = { actionsFor = null }) { Text("Закрыть") } },
        )
    }
    deleteFor?.let { f -> ConfirmDialog("Удалить «${f.name}»?", if (f.type == "dir") "Папка будет удалена вместе со всем содержимым." else "Файл будет удалён.", "Удалить", { deleteFor = null }) { vm.deleteFile(f.path) } }
    if (mkdir) TextInputDialog("Новая папка", "", "Название", confirm = "Создать", onDismiss = { mkdir = false }) { vm.mkdir(it) }
}

@Composable
private fun BottomAction(icon: androidx.compose.ui.graphics.vector.ImageVector, text: String, modifier: Modifier, onClick: () -> Unit) {
    val shape = RoundedCornerShape(16.dp)
    Row(
        modifier.height(50.dp).clip(shape).background(AC.Surface2).border(1.dp, AC.Stroke, shape).clickable(onClick = onClick),
        horizontalArrangement = Arrangement.Center, verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(icon, null, Modifier.size(20.dp), tint = AC.Violet)
        Spacer(Modifier.width(8.dp))
        Text(text, style = MaterialTheme.typography.labelLarge, color = AC.Text)
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun FileRow(f: FileItem, onClick: () -> Unit, onLong: () -> Unit) {
    val haptic = LocalHapticFeedback.current
    val (icon, tint) = when {
        f.type == "dir" -> Icons.Rounded.Folder to AC.Violet
        f.type == "link" -> Icons.Rounded.Link to AC.TextDim
        IMG.containsMatchIn(f.name) -> Icons.Rounded.Image to AC.Green
        CODE.containsMatchIn(f.name) -> Icons.Rounded.Description to AC.Blue
        else -> Icons.AutoMirrored.Rounded.InsertDriveFile to AC.TextDim
    }
    Row(
        Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp))
            .combinedClickable(onClick = onClick, onLongClick = { haptic.performHapticFeedback(HapticFeedbackType.LongPress); onLong() })
            .padding(horizontal = 10.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        IconBubble(icon, tint, size = 40.dp)
        Spacer(Modifier.width(12.dp))
        Column(Modifier.weight(1f)) {
            Text(f.name, style = MaterialTheme.typography.bodyLarge, color = AC.Text, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(if (f.type == "dir") "папка" else fmtSize(f.size), style = MaterialTheme.typography.labelSmall, color = AC.TextFaint)
        }
        if (f.type == "dir") Icon(Icons.Rounded.ChevronRight, null, tint = AC.TextFaint)
    }
}

@Composable
private fun FilePreviewDialog(vm: MainViewModel, f: FileItem, onDismiss: () -> Unit) {
    var data by remember { mutableStateOf<FilePreview?>(null) }
    var loading by remember { mutableStateOf(true) }
    LaunchedEffect(f.path) { data = vm.preview(f.path); loading = false }
    Dialog(onDismissRequest = onDismiss, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Column(Modifier.fillMaxSize().background(AC.Bg)) {
            ScreenHeader(f.name, fmtSize(f.size), onDismiss) {
                IconButton(onClick = { vm.download(f.path, false) }) { Icon(Icons.Rounded.Download, "Скачать", tint = AC.Violet) }
            }
            Box(Modifier.weight(1f).fillMaxWidth()) {
                val d = data
                when {
                    loading -> CircularProgressIndicator(Modifier.align(Alignment.Center), color = AC.Violet)
                    d == null -> Text("Не удалось открыть файл", Modifier.align(Alignment.Center), color = AC.TextDim)
                    d.kind == "image" && d.dataUrl != null -> {
                        val bmp = dataImage(d.dataUrl)
                        if (bmp != null) Image(bmp.asImageBitmap(), null, Modifier.fillMaxSize().padding(12.dp), contentScale = ContentScale.Fit)
                    }
                    d.kind == "binary" -> Column(Modifier.align(Alignment.Center).padding(32.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                        IconBubble(Icons.AutoMirrored.Rounded.InsertDriveFile, AC.TextDim, size = 64.dp)
                        Spacer(Modifier.height(12.dp))
                        Text("Двоичный файл — предпросмотр недоступен", color = AC.TextDim, textAlign = TextAlign.Center)
                        Spacer(Modifier.height(16.dp))
                        TextButton(onClick = { vm.download(f.path, false) }) { Text("Скачать") }
                    }
                    else -> {
                        val text = d.text.orEmpty().let { if (it.length > 200_000) it.take(200_000) else it }
                        LazyColumn(contentPadding = PaddingValues(12.dp)) {
                            item {
                                if ((d.ext ?: "").lowercase() == "md") Markdown(text)
                                else CodeBlock(text, d.ext ?: "", maxCollapsedLines = 4000)
                                if (d.truncated || (d.text?.length ?: 0) > 200_000) Text("Показано начало файла", Modifier.padding(8.dp), color = AC.TextFaint)
                            }
                        }
                    }
                }
            }
            Spacer(Modifier.navigationBarsPadding())
        }
    }
}
