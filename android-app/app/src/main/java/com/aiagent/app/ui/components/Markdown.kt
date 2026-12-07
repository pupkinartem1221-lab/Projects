package com.aiagent.app.ui.components

import androidx.compose.animation.animateContentSize
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Check
import androidx.compose.material.icons.rounded.ContentCopy
import androidx.compose.material.icons.rounded.UnfoldLess
import androidx.compose.material.icons.rounded.UnfoldMore
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withLink
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.aiagent.app.ui.theme.AC
import com.aiagent.app.ui.theme.Mono
import kotlinx.coroutines.delay
import org.commonmark.ext.autolink.AutolinkExtension
import org.commonmark.ext.gfm.strikethrough.Strikethrough
import org.commonmark.ext.gfm.strikethrough.StrikethroughExtension
import org.commonmark.ext.gfm.tables.TableBlock
import org.commonmark.ext.gfm.tables.TableCell
import org.commonmark.ext.gfm.tables.TableHead
import org.commonmark.ext.gfm.tables.TableRow
import org.commonmark.ext.gfm.tables.TablesExtension
import org.commonmark.node.BlockQuote
import org.commonmark.node.BulletList
import org.commonmark.node.Code
import org.commonmark.node.Emphasis
import org.commonmark.node.FencedCodeBlock
import org.commonmark.node.HardLineBreak
import org.commonmark.node.Heading
import org.commonmark.node.HtmlBlock
import org.commonmark.node.HtmlInline
import org.commonmark.node.Image
import org.commonmark.node.IndentedCodeBlock
import org.commonmark.node.Link
import org.commonmark.node.ListItem
import org.commonmark.node.Node
import org.commonmark.node.OrderedList
import org.commonmark.node.Paragraph
import org.commonmark.node.SoftLineBreak
import org.commonmark.node.StrongEmphasis
import org.commonmark.node.ThematicBreak
import org.commonmark.parser.Parser

sealed interface MdBlock {
    data class Para(val text: AnnotatedString) : MdBlock
    data class Head(val level: Int, val text: AnnotatedString) : MdBlock
    data class CodeB(val lang: String, val code: String) : MdBlock
    data class Quote(val children: List<MdBlock>) : MdBlock
    data class ListB(val ordered: Boolean, val start: Int, val items: List<List<MdBlock>>) : MdBlock
    data object Rule : MdBlock
    data class Table(val head: List<AnnotatedString>, val rows: List<List<AnnotatedString>>) : MdBlock
}

private val parser: Parser = Parser.builder()
    .extensions(listOf(TablesExtension.create(), StrikethroughExtension.create(), AutolinkExtension.create()))
    .build()

private val linkStyle = TextLinkStyles(SpanStyle(color = AC.Blue, textDecoration = TextDecoration.Underline))
private val codeSpan = SpanStyle(fontFamily = Mono, fontSize = 0.88.em(), background = Color(0x2E8B7CF6), color = Color(0xFFE2DBFF))

private fun Double.em() = androidx.compose.ui.unit.TextUnit(this.toFloat(), androidx.compose.ui.unit.TextUnitType.Em)

object Md {
    fun parse(src: String): List<MdBlock> = runCatching { blocks(parser.parse(src)) }.getOrElse { listOf(MdBlock.Para(AnnotatedString(src))) }

    private fun children(n: Node): Sequence<Node> = generateSequence(n.firstChild) { it.next }

    private fun blocks(parent: Node): List<MdBlock> = children(parent).mapNotNull { block(it) }.toList()

    private fun block(n: Node): MdBlock? = when (n) {
        is Paragraph -> MdBlock.Para(inline(n))
        is Heading -> MdBlock.Head(n.level, inline(n))
        is FencedCodeBlock -> MdBlock.CodeB(n.info?.trim()?.substringBefore(' ') ?: "", n.literal.trimEnd('\n'))
        is IndentedCodeBlock -> MdBlock.CodeB("", n.literal.trimEnd('\n'))
        is BlockQuote -> MdBlock.Quote(blocks(n))
        is BulletList -> MdBlock.ListB(false, 1, children(n).filterIsInstance<ListItem>().map { blocks(it) }.toList())
        is OrderedList -> MdBlock.ListB(true, n.markerStartNumber ?: 1, children(n).filterIsInstance<ListItem>().map { blocks(it) }.toList())
        is ThematicBreak -> MdBlock.Rule
        is HtmlBlock -> MdBlock.Para(AnnotatedString(n.literal.trim()))
        is TableBlock -> table(n)
        else -> if (n.firstChild != null) MdBlock.Para(inline(n)) else null
    }

    private fun table(t: TableBlock): MdBlock {
        var head = emptyList<AnnotatedString>()
        val rows = mutableListOf<List<AnnotatedString>>()
        children(t).forEach { section ->
            children(section).filterIsInstance<TableRow>().forEach { row ->
                val cells = children(row).filterIsInstance<TableCell>().map { inline(it) }.toList()
                if (section is TableHead) head = cells else rows += cells
            }
        }
        return MdBlock.Table(head, rows)
    }

    fun inline(n: Node): AnnotatedString = buildAnnotatedString { appendInline(this, n) }

    private fun appendInline(b: AnnotatedString.Builder, parent: Node) {
        children(parent).forEach { n ->
            when (n) {
                is org.commonmark.node.Text -> b.append(n.literal)
                is SoftLineBreak -> b.append(" ")
                is HardLineBreak -> b.append("\n")
                is Code -> b.withStyle(codeSpan) { append("\u2009${n.literal}\u2009") }
                is Emphasis -> b.withStyle(SpanStyle(fontStyle = FontStyle.Italic)) { appendInline(b, n) }
                is StrongEmphasis -> b.withStyle(SpanStyle(fontWeight = FontWeight.Bold, color = Color.White)) { appendInline(b, n) }
                is Strikethrough -> b.withStyle(SpanStyle(textDecoration = TextDecoration.LineThrough, color = AC.TextDim)) { appendInline(b, n) }
                is Link -> {
                    val url = n.destination
                    if (url.startsWith("http://") || url.startsWith("https://") || url.startsWith("mailto:")) {
                        b.withLink(LinkAnnotation.Url(url, linkStyle)) { appendInline(b, n) }
                    } else appendInline(b, n)
                }
                is Image -> b.withLink(LinkAnnotation.Url(n.destination, linkStyle)) { append("🖼 "); appendInline(b, n); if (n.firstChild == null) append("изображение") }
                is HtmlInline -> b.append(n.literal)
                else -> appendInline(b, n)
            }
        }
    }
}

@Composable
fun Markdown(text: String, modifier: Modifier = Modifier, scale: Float = 1f) {
    val blocks = remember(text) { Md.parse(text) }
    MdBlocks(blocks, modifier, scale)
}

@Composable
private fun MdBlocks(blocks: List<MdBlock>, modifier: Modifier = Modifier, scale: Float) {
    Column(modifier, verticalArrangement = Arrangement.spacedBy(10.dp)) {
        blocks.forEach { MdBlockView(it, scale) }
    }
}

@Composable
private fun MdBlockView(b: MdBlock, scale: Float) {
    val body = MaterialTheme.typography.bodyLarge.let { it.copy(fontSize = it.fontSize * scale, lineHeight = it.lineHeight * scale, color = AC.Text) }
    when (b) {
        is MdBlock.Para -> Text(b.text, style = body)
        is MdBlock.Head -> {
            val st = when (b.level) {
                1 -> MaterialTheme.typography.headlineSmall
                2 -> MaterialTheme.typography.titleLarge
                3 -> MaterialTheme.typography.titleMedium
                else -> MaterialTheme.typography.titleSmall
            }
            Text(b.text, style = st.copy(fontSize = st.fontSize * scale, color = Color.White), modifier = Modifier.padding(top = 6.dp))
        }
        is MdBlock.CodeB -> CodeBlock(b.code, b.lang)
        is MdBlock.Quote -> MdBlocks(
            b.children,
            Modifier.fillMaxWidth().drawBehind {
                drawRoundRect(AC.Violet.copy(alpha = 0.6f), size = androidx.compose.ui.geometry.Size(3.dp.toPx(), size.height), cornerRadius = androidx.compose.ui.geometry.CornerRadius(2.dp.toPx()))
            }.padding(start = 14.dp),
            scale,
        )
        is MdBlock.ListB -> Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
            b.items.forEachIndexed { i, item ->
                Row {
                    Text(
                        if (b.ordered) "${b.start + i}." else "•",
                        style = body.copy(color = AC.Violet, fontWeight = FontWeight.Bold),
                        modifier = Modifier.widthIn(min = if (b.ordered) 26.dp else 18.dp),
                    )
                    MdBlocks(item, Modifier.weight(1f), scale)
                }
            }
        }
        MdBlock.Rule -> Box(Modifier.fillMaxWidth().padding(vertical = 6.dp).height(1.dp).background(AC.Stroke))
        is MdBlock.Table -> MdTable(b, scale)
    }
}

@Composable
private fun MdTable(t: MdBlock.Table, scale: Float) {
    val cols = maxOf(t.head.size, t.rows.maxOfOrNull { it.size } ?: 0)
    if (cols == 0) return
    val style = MaterialTheme.typography.bodyMedium.let { it.copy(fontSize = it.fontSize * scale) }
    val shape = RoundedCornerShape(12.dp)
    Box(Modifier.clip(shape).border(1.dp, AC.Stroke, shape).horizontalScroll(rememberScrollState())) {
        val allRows = (if (t.head.isNotEmpty()) listOf(t.head) else emptyList()) + t.rows
        Layout(content = {
            allRows.forEachIndexed { ri, row ->
                for (ci in 0 until cols) {
                    val header = ri == 0 && t.head.isNotEmpty()
                    Box(
                        Modifier
                            .background(if (header) AC.Surface3 else if (ri % 2 == 0) AC.Surface2.copy(alpha = 0.5f) else Color.Transparent)
                            .padding(horizontal = 12.dp, vertical = 8.dp),
                    ) {
                        Text(row.getOrNull(ci) ?: AnnotatedString(""), style = if (header) style.copy(fontWeight = FontWeight.Bold, color = Color.White) else style.copy(color = AC.Text))
                    }
                }
            }
        }) { measurables, _ ->
            val maxCell = 280.dp.roundToPx()
            val rowsN = allRows.size
            // Размеры столбцов и строк — через intrinsic-замеры (measure() можно вызвать у ячейки только один раз).
            val widths = IntArray(cols) { c -> (0 until rowsN).maxOf { r -> measurables[r * cols + c].maxIntrinsicWidth(Constraints.Infinity).coerceAtMost(maxCell) } }
            val heights = IntArray(rowsN) { r -> (0 until cols).maxOf { c -> measurables[r * cols + c].minIntrinsicHeight(widths[c]) } }
            // Ячейки — точно по сетке, чтобы фон строк был ровным.
            val fixed = measurables.mapIndexed { i, m -> m.measure(Constraints.fixed(widths[i % cols], heights[i / cols])) }
            layout(widths.sum(), heights.sum()) {
                var y = 0
                for (r in 0 until rowsN) {
                    var x = 0
                    for (c in 0 until cols) { fixed[r * cols + c].place(x, y); x += widths[c] }
                    y += heights[r]
                }
            }
        }
    }
}

@Composable
fun CodeBlock(code: String, lang: String, modifier: Modifier = Modifier, maxCollapsedLines: Int = 28) {
    val copy = rememberCopy()
    var copied by remember { mutableStateOf(false) }
    val lines = remember(code) { code.count { it == '\n' } + 1 }
    var expanded by remember { mutableStateOf(false) }
    val collapsible = lines > maxCollapsedLines
    val shown = if (collapsible && !expanded) code.lineSequence().take(maxCollapsedLines).joinToString("\n") else code
    val highlighted = remember(shown, lang) { Highlighter.highlight(shown, lang) }
    LaunchedEffect(copied) { if (copied) { delay(1600); copied = false } }
    val shape = RoundedCornerShape(14.dp)
    Column(modifier.fillMaxWidth().clip(shape).background(AC.CodeBg).border(1.dp, AC.Stroke, shape).animateContentSize()) {
        Row(
            Modifier.fillMaxWidth().background(Color(0xFF12121D)).padding(start = 14.dp, end = 6.dp, top = 4.dp, bottom = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(lang.ifBlank { "код" }, style = MaterialTheme.typography.labelMedium, color = AC.TextDim, modifier = Modifier.weight(1f))
            if (collapsible) {
                SmallIconAction(if (expanded) Icons.Rounded.UnfoldLess else Icons.Rounded.UnfoldMore, if (expanded) "Свернуть" else "Развернуть") { expanded = !expanded }
            }
            SmallIconAction(if (copied) Icons.Rounded.Check else Icons.Rounded.ContentCopy, if (copied) "Скопировано" else "Копировать") {
                copy(code); copied = true
            }
        }
        Box(Modifier.horizontalScroll(rememberScrollState()).padding(14.dp)) {
            Text(highlighted, style = TextStyle(fontFamily = Mono, fontSize = 13.sp, lineHeight = 19.sp, color = Color(0xFFD7D5E8)), softWrap = false)
        }
        if (collapsible && !expanded) {
            Text(
                "Показать всё (${lines} строк)",
                Modifier.fillMaxWidth().clickable { expanded = true }.padding(10.dp),
                style = MaterialTheme.typography.labelMedium, color = AC.Violet,
            )
        }
    }
}

@Composable
fun SmallIconAction(icon: androidx.compose.ui.graphics.vector.ImageVector, label: String, tint: Color = AC.TextDim, onClick: () -> Unit) {
    Row(
        Modifier.clip(RoundedCornerShape(8.dp)).clickable(onClick = onClick).padding(horizontal = 8.dp, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(5.dp),
    ) {
        Icon(icon, label, Modifier.size(15.dp), tint = tint)
        Text(label, style = MaterialTheme.typography.labelSmall, color = tint)
    }
}

/** Лёгкая подсветка синтаксиса: комментарии, строки, числа, ключевые слова. */
object Highlighter {
    private val kw = setOf(
        "if", "else", "for", "while", "do", "return", "function", "def", "class", "import", "from", "export", "const", "let", "var",
        "new", "try", "catch", "finally", "throw", "async", "await", "yield", "in", "of", "is", "not", "and", "or", "as", "with",
        "public", "private", "protected", "static", "final", "void", "int", "long", "float", "double", "bool", "boolean", "char",
        "string", "struct", "enum", "interface", "extends", "implements", "package", "fun", "val", "when", "object", "lambda",
        "pass", "break", "continue", "switch", "case", "default", "elif", "except", "raise", "self", "this", "super", "null",
        "None", "True", "False", "true", "false", "nil", "undefined", "fn", "impl", "pub", "use", "mod", "match", "type", "go",
        "func", "select", "then", "fi", "done", "echo", "local", "sudo", "export", "SELECT", "FROM", "WHERE", "INSERT", "UPDATE",
        "DELETE", "CREATE", "TABLE", "JOIN", "ON", "AS", "AND", "OR", "NOT", "NULL", "INTO", "VALUES", "ORDER", "BY", "GROUP",
    )
    private val hashComment = setOf("python", "py", "bash", "sh", "shell", "zsh", "ruby", "rb", "yaml", "yml", "toml", "r", "perl", "dockerfile", "makefile", "conf", "ini")
    private val token = Regex(
        "(?<c1>//[^\\n]*|/\\*[\\s\\S]*?(?:\\*/|$))|(?<c2>#[^\\n]*)|(?<s>\"(?:\\\\.|[^\"\\\\\\n])*\"?|'(?:\\\\.|[^'\\\\\\n])*'?|`(?:\\\\.|[^`\\\\])*`?)" +
            "|(?<n>\\b\\d+(?:\\.\\d+)?\\b)|(?<w>\\b[A-Za-z_][A-Za-z0-9_]*\\b)",
    )
    private val cComment = SpanStyle(color = Color(0xFF6E6C85), fontStyle = FontStyle.Italic)
    private val cString = SpanStyle(color = Color(0xFF86EFAC))
    private val cNum = SpanStyle(color = Color(0xFFFBBF24))
    private val cKw = SpanStyle(color = Color(0xFFC4B5FD), fontWeight = FontWeight.Medium)
    private val cFn = SpanStyle(color = Color(0xFF93C5FD))

    fun highlight(code: String, lang: String): AnnotatedString {
        if (code.length > 40_000) return AnnotatedString(code)
        val l = lang.lowercase()
        val hash = l in hashComment
        val slash = !hash || l.isEmpty()
        return buildAnnotatedString {
            append(code)
            token.findAll(code).forEach { m ->
                val g = m.groups
                val r = m.range
                when {
                    g["c1"] != null && slash && l != "python" -> addStyle(cComment, r.first, r.last + 1)
                    g["c2"] != null && (hash || l.isEmpty()) -> addStyle(cComment, r.first, r.last + 1)
                    g["s"] != null -> addStyle(cString, r.first, r.last + 1)
                    g["n"] != null -> addStyle(cNum, r.first, r.last + 1)
                    g["w"] != null -> {
                        val w = m.value
                        if (w in kw) addStyle(cKw, r.first, r.last + 1)
                        else if (r.last + 1 < code.length && code[r.last + 1] == '(') addStyle(cFn, r.first, r.last + 1)
                    }
                }
            }
        }
    }
}
