import AppKit
import SwiftUI

struct SolirMacChromeEffortSlider: View {
    let levels: [String]
    let selectedEffort: String
    let defaultEffort: String
    let modelName: String
    let isDark: Bool
    let strings: SolirMacChromeStrings
    let onSelectEffort: (String) -> Void

    @State private var dragFraction: CGFloat? = nil
    @State private var lastHapticIndex: Int? = nil
    @State private var resetRotation: Double = 0
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private struct EffortStop: Equatable {
        let id: String
        let tick: String
        let title: String
    }

    private var defaultBadgeTitle: String {
        let base = strings.text(.composerEffortDefault)
        if defaultEffort.isEmpty {
            return base
        }
        let sub = strings.effortLabel(defaultEffort)
        return "\(base) (\(sub))"
    }

    private var stops: [EffortStop] {
        var result = [
            EffortStop(
                id: "",
                tick: strings.text(.composerEffortAuto),
                title: defaultBadgeTitle
            )
        ]
        for level in levels {
            let label = strings.effortLabel(level)
            result.append(EffortStop(id: level, tick: label, title: label))
        }
        return result
    }

    private var projectionIndex: Int {
        guard !selectedEffort.isEmpty,
              let idx = stops.firstIndex(where: { $0.id == selectedEffort }) else {
            return 0
        }
        return idx
    }

    private var activeIndex: Int {
        let count = stops.count
        guard count > 1 else {
            return 0
        }
        if let dragFraction {
            let raw = Int(round(dragFraction * CGFloat(count - 1)))
            return min(max(raw, 0), count - 1)
        }
        return min(max(projectionIndex, 0), count - 1)
    }

    private var activeStop: EffortStop {
        stops[activeIndex]
    }

    private var activePalette: (accent: Color, gradient: [Color]) {
        palette(for: activeStop.id)
    }

    private var resetForeground: Color {
        if activeIndex == 0 {
            return Color.secondary.opacity(0.45)
        }
        return Color.secondary
    }

    private var trackFill: Color {
        if isDark {
            return Color.white.opacity(0.09)
        }
        return Color.black.opacity(0.07)
    }

    private var trackBorderOpacity: Double {
        if isDark {
            return 0.12
        }
        return 0.07
    }

    private var dotOpacity: Double {
        if isDark {
            return 0.30
        }
        return 0.24
    }

    private var activeShadowOpacity: Double {
        if activeIndex == 0 {
            return 0.12
        }
        return 0.34
    }

    private var thumbShadowOpacity: Double {
        if dragFraction != nil {
            return 0.26
        }
        return 0.18
    }

    private var thumbShadowRadius: CGFloat {
        if dragFraction != nil {
            return 6
        }
        return 4
    }

    private var thumbScale: CGFloat {
        if dragFraction != nil {
            return 1.09
        }
        return 1.0
    }

    private var trackSpringAnimation: Animation? {
        if dragFraction == nil {
            return .spring(response: 0.28, dampingFraction: 0.78)
        }
        return nil
    }

    var body: some View {
        let count = stops.count
        let displayFraction = resolvedDisplayFraction(count: count)

        VStack(spacing: 8) {
            HStack(alignment: .center) {
                Image(systemName: "bolt.fill")
                    .font(.system(size: 13.5, weight: .semibold))
                    .foregroundStyle(activePalette.accent)
                    .symbolEffect(.bounce, value: activeIndex)
                    .frame(width: 24, height: 24, alignment: .leading)

                Spacer(minLength: 4)

                VStack(spacing: 1.5) {
                    Text(activeStop.title)
                        .font(.system(size: 14.5, weight: .semibold))
                        .foregroundStyle(activePalette.accent)
                        .lineLimit(1)
                        .contentTransition(.numericText())
                    Text(modelName)
                        .font(.system(size: 11, design: .monospaced))
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                        .truncationMode(.middle)
                }

                Spacer(minLength: 4)

                Button {
                    withAnimation(.spring(response: 0.45, dampingFraction: 0.72)) {
                        resetRotation -= 360
                    }
                    dragFraction = nil
                    lastHapticIndex = nil
                    if projectionIndex != 0 {
                        NSHapticFeedbackManager.defaultPerformer.perform(.alignment, performanceTime: .now)
                    }
                    onSelectEffort("")
                } label: {
                    Image(systemName: "arrow.counterclockwise")
                        .font(.system(size: 12.5, weight: .medium))
                        .foregroundStyle(resetForeground)
                        .rotationEffect(.degrees(resetRotation))
                        .frame(width: 24, height: 24, alignment: .trailing)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .help(strings.text(.composerEffortResetTooltip))
            }

            GeometryReader { geo in
                let width = max(40, geo.size.width)
                let thumbRadius: CGFloat = 16
                let span = max(1, width - thumbRadius * 2)
                let thumbX = thumbRadius + span * displayFraction
                let fillWidth = min(width, max(30, thumbX + 15))

                ZStack(alignment: .leading) {
                    Capsule()
                        .fill(trackFill)
                        .frame(width: width, height: 30)
                        .overlay(
                            Capsule()
                                .stroke(Color.primary.opacity(trackBorderOpacity), lineWidth: 1)
                        )

                    ZStack {
                        LinearGradient(
                            colors: activePalette.gradient,
                            startPoint: .leading,
                            endPoint: .trailing
                        )

                        starlightOverlay(
                            width: fillWidth,
                            height: 30,
                            effortIndex: activeIndex,
                            maxIndex: max(1, count - 1)
                        )
                    }
                    .frame(width: fillWidth, height: 30)
                    .clipShape(Capsule())
                    .shadow(color: activePalette.accent.opacity(activeShadowOpacity), radius: 7, y: 2)

                    if count > 1 {
                        ForEach(0 ..< count, id: \.self) { idx in
                            if idx > activeIndex {
                                let dotX = thumbRadius + span * CGFloat(idx) / CGFloat(count - 1)
                                Circle()
                                    .fill(Color.primary.opacity(dotOpacity))
                                    .frame(width: 5, height: 5)
                                    .position(x: dotX, y: geo.size.height / 2)
                            }
                        }
                    }

                    Circle()
                        .fill(Color.white)
                        .frame(width: 32, height: 32)
                        .overlay(
                            Circle()
                                .stroke(Color.black.opacity(0.10), lineWidth: 1)
                        )
                        .shadow(color: .black.opacity(thumbShadowOpacity), radius: thumbShadowRadius, y: 1.5)
                        .scaleEffect(thumbScale)
                        .position(x: thumbX, y: geo.size.height / 2)
                }
                .contentShape(Rectangle())
                .gesture(
                    DragGesture(minimumDistance: 0, coordinateSpace: .local)
                        .onChanged { value in
                            guard count > 1 else {
                                return
                            }
                            let clamped = min(max(value.location.x, thumbRadius), thumbRadius + span)
                            let fraction = (clamped - thumbRadius) / span
                            dragFraction = fraction
                            let nearest = min(max(Int(round(fraction * CGFloat(count - 1))), 0), count - 1)
                            if lastHapticIndex != nearest {
                                lastHapticIndex = nearest
                                NSHapticFeedbackManager.defaultPerformer.perform(.alignment, performanceTime: .now)
                            }
                        }
                        .onEnded { value in
                            guard count > 1 else {
                                dragFraction = nil
                                return
                            }
                            let clamped = min(max(value.location.x, thumbRadius), thumbRadius + span)
                            let fraction = (clamped - thumbRadius) / span
                            let nearest = min(max(Int(round(fraction * CGFloat(count - 1))), 0), count - 1)
                            withAnimation(.spring(response: 0.26, dampingFraction: 0.78)) {
                                dragFraction = nil
                            }
                            lastHapticIndex = nil
                            onSelectEffort(stops[nearest].id)
                        }
                )
                .animation(trackSpringAnimation, value: activeIndex)
            }
            .frame(height: 34)

            GeometryReader { geo in
                let width = max(40, geo.size.width)
                let thumbRadius: CGFloat = 16
                let span = max(1, width - thumbRadius * 2)

                ZStack {
                    ForEach(Array(stops.enumerated()), id: \.offset) { idx, stop in
                        let labelX = tickPositionX(idx: idx, count: count, width: width, thumbRadius: thumbRadius, span: span)
                        Button {
                            withAnimation(.spring(response: 0.26, dampingFraction: 0.78)) {
                                dragFraction = nil
                            }
                            if activeIndex != idx {
                                NSHapticFeedbackManager.defaultPerformer.perform(.alignment, performanceTime: .now)
                            }
                            onSelectEffort(stop.id)
                        } label: {
                            Text(stop.tick)
                                .font(.system(size: 10, weight: tickWeight(idx == activeIndex)))
                                .foregroundStyle(tickColor(idx == activeIndex))
                                .lineLimit(1)
                                .padding(.vertical, 2)
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .position(x: labelX, y: geo.size.height / 2)
                    }
                }
            }
            .frame(height: 15)
        }
        .animation(.easeInOut(duration: 0.22), value: activeIndex)
        .onChange(of: levels) { _, _ in
            dragFraction = nil
            lastHapticIndex = nil
        }
        .onChange(of: modelName) { _, _ in
            dragFraction = nil
            lastHapticIndex = nil
        }
    }

    private func resolvedDisplayFraction(count: Int) -> CGFloat {
        if let dragFraction {
            return dragFraction
        }
        guard count > 1 else {
            return 0
        }
        return CGFloat(activeIndex) / CGFloat(count - 1)
    }

    private func tickPositionX(
        idx: Int,
        count: Int,
        width: CGFloat,
        thumbRadius: CGFloat,
        span: CGFloat
    ) -> CGFloat {
        if count > 1 {
            return thumbRadius + span * CGFloat(idx) / CGFloat(count - 1)
        }
        return width / 2
    }

    private func tickWeight(_ active: Bool) -> Font.Weight {
        if active {
            return .semibold
        }
        return .regular
    }

    private func tickColor(_ active: Bool) -> Color {
        if active {
            return activePalette.accent
        }
        return Color.secondary
    }

    private func starlightOverlay(
        width: CGFloat,
        height: CGFloat,
        effortIndex: Int,
        maxIndex: Int
    ) -> some View {
        TimelineView(.animation(minimumInterval: 1.0 / 60.0, paused: reduceMotion)) { timeline in
            Canvas { context, size in
                let t = timeline.date.timeIntervalSinceReferenceDate
                let ratio = Double(effortIndex) / Double(max(1, maxIndex))

                let shimmerCycle = (t * (0.28 + ratio * 0.22)).truncatingRemainder(dividingBy: 1.0)
                let shimmerX = -40 + shimmerCycle * (size.width + 80)
                let bandPath = Path { p in
                    p.move(to: CGPoint(x: shimmerX, y: 0))
                    p.addLine(to: CGPoint(x: shimmerX + 34, y: 0))
                    p.addLine(to: CGPoint(x: shimmerX + 18, y: size.height))
                    p.addLine(to: CGPoint(x: shimmerX - 16, y: size.height))
                    p.closeSubpath()
                }
                let sheenOpacity: Double
                if effortIndex == 0 {
                    sheenOpacity = 0.08
                } else {
                    sheenOpacity = 0.16
                }
                context.fill(bandPath, with: .color(.white.opacity(sheenOpacity)))

                let particleCount: Int
                if effortIndex == 0 {
                    particleCount = 4
                } else {
                    particleCount = 6 + effortIndex * 2
                }
                let speedScale = 0.55 + ratio * 1.15
                let usableW = max(12.0, Double(size.width) - 10.0)
                let baseAlpha: Double
                if effortIndex == 0 {
                    baseAlpha = 0.45
                } else {
                    baseAlpha = 0.88
                }

                for i in 0 ..< particleCount {
                    let seed1 = sin(Double(i) * 12.9898 + 1.7) * 43758.5453
                    let seed2 = sin(Double(i) * 78.233 + 3.1) * 24634.6345
                    let baseX = seed1 - floor(seed1)
                    let baseY = seed2 - floor(seed2)

                    let px = 4.0 + ((baseX + t * 0.09 * speedScale)
                        .truncatingRemainder(dividingBy: 1.0)) * usableW
                    let waveY = sin(t * (1.4 + baseX * 1.2) + Double(i) * 1.9) * 3.0
                    let py = min(max(4.0, 5.0 + baseY * (Double(size.height) - 10.0) + waveY), Double(size.height) - 4.0)

                    let twinkle = 0.35 + 0.65 * (0.5 + 0.5 * sin(t * (2.6 + baseY * 2.4) + Double(i) * 2.1))
                    let coreR = 1.05 + baseX * 0.95
                    let alpha = twinkle * baseAlpha

                    let haloRect = CGRect(
                        x: px - coreR * 2.4,
                        y: py - coreR * 2.4,
                        width: coreR * 4.8,
                        height: coreR * 4.8
                    )
                    context.fill(Path(ellipseIn: haloRect), with: .color(.white.opacity(alpha * 0.28)))

                    let coreRect = CGRect(
                        x: px - coreR,
                        y: py - coreR,
                        width: coreR * 2,
                        height: coreR * 2
                    )
                    context.fill(Path(ellipseIn: coreRect), with: .color(.white.opacity(alpha)))
                }
            }
        }
        .frame(width: width, height: height)
        .allowsHitTesting(false)
    }

    private func palette(for level: String) -> (accent: Color, gradient: [Color]) {
        switch level.lowercased() {
        case "low":
            return (
                Color(red: 2 / 255, green: 132 / 255, blue: 199 / 255),
                [
                    Color(red: 56 / 255, green: 189 / 255, blue: 248 / 255),
                    Color(red: 2 / 255, green: 132 / 255, blue: 199 / 255),
                ]
            )
        case "medium":
            return (
                Color(red: 37 / 255, green: 99 / 255, blue: 235 / 255),
                [
                    Color(red: 79 / 255, green: 139 / 255, blue: 255 / 255),
                    Color(red: 37 / 255, green: 99 / 255, blue: 235 / 255),
                ]
            )
        case "high":
            return (
                Color(red: 37 / 255, green: 99 / 255, blue: 235 / 255),
                [
                    Color(red: 59 / 255, green: 130 / 255, blue: 246 / 255),
                    Color(red: 37 / 255, green: 99 / 255, blue: 235 / 255),
                    Color(red: 67 / 255, green: 97 / 255, blue: 238 / 255),
                ]
            )
        case "xhigh":
            return (
                Color(red: 109 / 255, green: 40 / 255, blue: 217 / 255),
                [
                    Color(red: 99 / 255, green: 102 / 255, blue: 241 / 255),
                    Color(red: 124 / 255, green: 58 / 255, blue: 237 / 255),
                ]
            )
        case "max":
            return (
                Color(red: 190 / 255, green: 24 / 255, blue: 93 / 255),
                [
                    Color(red: 139 / 255, green: 92 / 255, blue: 246 / 255),
                    Color(red: 219 / 255, green: 39 / 255, blue: 119 / 255),
                ]
            )
        case "ultra":
            return (
                Color(red: 217 / 255, green: 119 / 255, blue: 6 / 255),
                [
                    Color(red: 147 / 255, green: 51 / 255, blue: 234 / 255),
                    Color(red: 245 / 255, green: 158 / 255, blue: 11 / 255),
                ]
            )
        default:
            if isDark {
                return (
                    Color(red: 161 / 255, green: 161 / 255, blue: 170 / 255),
                    [
                        Color(red: 113 / 255, green: 113 / 255, blue: 122 / 255),
                        Color(red: 82 / 255, green: 82 / 255, blue: 91 / 255),
                    ]
                )
            }
            return (
                Color(red: 87 / 255, green: 83 / 255, blue: 78 / 255),
                [
                    Color(red: 120 / 255, green: 113 / 255, blue: 108 / 255),
                    Color(red: 87 / 255, green: 83 / 255, blue: 78 / 255),
                ]
            )
        }
    }
}
