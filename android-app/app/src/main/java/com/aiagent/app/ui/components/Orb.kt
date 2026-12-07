package com.aiagent.app.ui.components

import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.rotate
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.aiagent.app.ui.theme.AC
import kotlin.math.min

/** Фирменный знак: светящаяся «искра» с орбитой. active — пульсирует и вращается быстрее. */
@Composable
fun Orb(size: Dp = 96.dp, active: Boolean = true, modifier: Modifier = Modifier) {
    val t = rememberInfiniteTransition(label = "orb")
    val spin by t.animateFloat(0f, 360f, infiniteRepeatable(tween(if (active) 5200 else 14000, easing = LinearEasing)), label = "spin")
    val pulse by t.animateFloat(0f, 1f, infiniteRepeatable(tween(2400, easing = LinearEasing), RepeatMode.Restart), label = "pulse")
    val breathe by t.animateFloat(0.92f, 1.06f, infiniteRepeatable(tween(1800), RepeatMode.Reverse), label = "breathe")
    Canvas(modifier.size(size)) {
        val r = min(this.size.width, this.size.height) / 2f
        val c = center
        // мягкое свечение
        drawCircle(Brush.radialGradient(listOf(AC.Violet.copy(alpha = 0.45f), Color.Transparent), c, r * 1.0f), r, c)
        if (active) {
            for (k in 0..1) {
                val p = (pulse + k * 0.5f) % 1f
                drawCircle(AC.Violet.copy(alpha = (1f - p) * 0.5f), r * (0.5f + 0.5f * p), c, style = Stroke(width = r * 0.025f))
            }
        }
        // орбита
        rotate(spin, c) {
            drawCircle(
                Brush.sweepGradient(listOf(AC.Violet, AC.Blue.copy(alpha = 0.15f), AC.Green, AC.Violet), c),
                r * 0.78f, c, style = Stroke(width = r * 0.05f),
            )
            drawCircle(AC.Green, r * 0.07f, Offset(c.x + r * 0.78f * 0.707f, c.y - r * 0.78f * 0.707f))
        }
        // искра
        val s = r * 0.62f * (if (active) breathe else 1f)
        val k = 0.12f
        val path = Path().apply {
            moveTo(c.x, c.y - s)
            cubicTo(c.x + s * k, c.y - s * 0.38f, c.x + s * 0.38f, c.y - s * k, c.x + s, c.y)
            cubicTo(c.x + s * 0.38f, c.y + s * k, c.x + s * k, c.y + s * 0.38f, c.x, c.y + s)
            cubicTo(c.x - s * k, c.y + s * 0.38f, c.x - s * 0.38f, c.y + s * k, c.x - s, c.y)
            cubicTo(c.x - s * 0.38f, c.y - s * k, c.x - s * k, c.y - s * 0.38f, c.x, c.y - s)
            close()
        }
        drawPath(path, Brush.linearGradient(listOf(Color.White, Color(0xFFC4B5FD), AC.Blue), Offset(c.x - s, c.y - s), Offset(c.x + s, c.y + s)))
    }
}
