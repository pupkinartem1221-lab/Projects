package com.aiagent.app.ui.theme

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontVariation
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.foundation.shape.RoundedCornerShape
import com.aiagent.app.R

object AC {
    val Bg = Color(0xFF07070C)
    val Surface = Color(0xFF0E0E17)
    val Surface2 = Color(0xFF151522)
    val Surface3 = Color(0xFF1C1C2C)
    val Stroke = Color(0x1FFFFFFF)
    val StrokeStrong = Color(0x33FFFFFF)
    val Text = Color(0xFFECEBF5)
    val TextDim = Color(0xFFA9A7BE)
    val TextFaint = Color(0xFF6E6C85)
    val Violet = Color(0xFFA78BFA)
    val VioletDeep = Color(0xFF7C3AED)
    val Blue = Color(0xFF60A5FA)
    val Green = Color(0xFF34D399)
    val Amber = Color(0xFFFBBF24)
    val Red = Color(0xFFF87171)
    val CodeBg = Color(0xFF0A0A12)

    val Accent = Brush.linearGradient(listOf(Violet, Blue))
    val AccentWide = Brush.linearGradient(listOf(Violet, Blue, Green))
    val UserBubble = Brush.linearGradient(listOf(Color(0xFF2A2350), Color(0xFF1E2A4D)))
}

@OptIn(androidx.compose.ui.text.ExperimentalTextApi::class)
private fun manrope(w: Int) = Font(R.font.manrope, FontWeight(w), variationSettings = FontVariation.Settings(FontVariation.weight(w)))
@OptIn(androidx.compose.ui.text.ExperimentalTextApi::class)
private fun mono(w: Int) = Font(R.font.jetbrains_mono, FontWeight(w), variationSettings = FontVariation.Settings(FontVariation.weight(w)))

val Manrope = FontFamily(manrope(400), manrope(500), manrope(600), manrope(700), manrope(800))
val Mono = FontFamily(mono(400), mono(500), mono(700))

private val base = Typography()
private fun TextStyle.m() = copy(fontFamily = Manrope)

val AppTypography = Typography(
    displayLarge = base.displayLarge.m(),
    displayMedium = base.displayMedium.m(),
    displaySmall = base.displaySmall.m(),
    headlineLarge = base.headlineLarge.m().copy(fontWeight = FontWeight.ExtraBold, letterSpacing = (-0.5).sp),
    headlineMedium = base.headlineMedium.m().copy(fontWeight = FontWeight.ExtraBold, letterSpacing = (-0.4).sp),
    headlineSmall = base.headlineSmall.m().copy(fontWeight = FontWeight.Bold),
    titleLarge = base.titleLarge.m().copy(fontWeight = FontWeight.Bold),
    titleMedium = base.titleMedium.m().copy(fontWeight = FontWeight.Bold),
    titleSmall = base.titleSmall.m().copy(fontWeight = FontWeight.SemiBold),
    bodyLarge = base.bodyLarge.m().copy(fontSize = 16.sp, lineHeight = 25.sp),
    bodyMedium = base.bodyMedium.m().copy(fontSize = 14.5.sp, lineHeight = 21.sp),
    bodySmall = base.bodySmall.m(),
    labelLarge = base.labelLarge.m().copy(fontWeight = FontWeight.Bold),
    labelMedium = base.labelMedium.m().copy(fontWeight = FontWeight.SemiBold),
    labelSmall = base.labelSmall.m().copy(fontWeight = FontWeight.SemiBold),
)

private val scheme = darkColorScheme(
    primary = AC.Violet,
    onPrimary = Color(0xFF14102B),
    primaryContainer = Color(0xFF2C2357),
    onPrimaryContainer = Color(0xFFE4DCFF),
    secondary = AC.Blue,
    onSecondary = Color(0xFF07152B),
    secondaryContainer = Color(0xFF1D2B48),
    onSecondaryContainer = Color(0xFFD6E5FF),
    tertiary = AC.Green,
    onTertiary = Color(0xFF032118),
    background = AC.Bg,
    onBackground = AC.Text,
    surface = AC.Surface,
    onSurface = AC.Text,
    surfaceVariant = AC.Surface2,
    onSurfaceVariant = AC.TextDim,
    surfaceContainerLowest = AC.Bg,
    surfaceContainerLow = AC.Surface,
    surfaceContainer = AC.Surface2,
    surfaceContainerHigh = AC.Surface3,
    surfaceContainerHighest = Color(0xFF242437),
    surfaceBright = Color(0xFF2A2A40),
    outline = AC.StrokeStrong,
    outlineVariant = AC.Stroke,
    error = AC.Red,
    onError = Color(0xFF2B0707),
    errorContainer = Color(0xFF3A1518),
    onErrorContainer = Color(0xFFFFD9D9),
    inverseSurface = AC.Text,
    inverseOnSurface = AC.Bg,
    scrim = Color(0xCC000000),
)

private val shapes = Shapes(
    extraSmall = RoundedCornerShape(8.dp),
    small = RoundedCornerShape(12.dp),
    medium = RoundedCornerShape(16.dp),
    large = RoundedCornerShape(22.dp),
    extraLarge = RoundedCornerShape(28.dp),
)

@Composable
fun AIAgentTheme(content: @Composable () -> Unit) {
    MaterialTheme(colorScheme = scheme, typography = AppTypography, shapes = shapes, content = content)
}
