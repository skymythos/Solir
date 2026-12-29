import Foundation

@main
struct WindowZoomChecks {
    static func main() {
        verifyFillAndDynamicDockTracking()
        verifyClampingWhenWorkAreaShrinks()
        verifyManualDragAndLiveResizeDisengage()
        verifyExternalAnimationPreservesRestoreFrame()
        verifyFullScreenAndNonResizableGuards()
    }

    private static func verifyFillAndDynamicDockTracking() {
        let initial = WorkAreaRect(x: 174, y: 130, width: 1380, height: 880)
        let bottomDock = WorkAreaRect(x: 0, y: 72, width: 1728, height: 1007)
        let hiddenDock = WorkAreaRect(x: 0, y: 0, width: 1728, height: 1079)
        let leftDock = WorkAreaRect(x: 68, y: 0, width: 1660, height: 1079)
        let rightDock = WorkAreaRect(x: 0, y: 0, width: 1656, height: 1079)

        var machine = WorkAreaZoomMachine(initialFrame: initial, initialWorkArea: bottomDock)
        precondition(!machine.isFilled)

        let filled = machine.toggle(
            currentFrame: initial,
            workArea: bottomDock,
            isFullScreen: false,
            isMiniaturized: false,
            isResizable: true
        )
        precondition(filled == bottomDock)
        precondition(machine.isFilled)
        precondition(machine.restoreFrame == initial)

        let expandedOnDockHide = machine.reconcileWorkAreaChange(
            currentFrame: bottomDock,
            workArea: hiddenDock,
            isFullScreen: false,
            isMiniaturized: false
        )
        precondition(expandedOnDockHide == hiddenDock)
        precondition(machine.isFilled)
        precondition(machine.restoreFrame == initial)

        let shiftedForLeftDock = machine.reconcileWorkAreaChange(
            currentFrame: hiddenDock,
            workArea: leftDock,
            isFullScreen: false,
            isMiniaturized: false
        )
        precondition(shiftedForLeftDock == leftDock)
        precondition(machine.restoreFrame == initial)

        let earlyGeometryOnRightDock = machine.observeExternalGeometry(
            currentFrame: leftDock,
            previousFrame: leftDock,
            workArea: rightDock,
            isFullScreen: false,
            isMiniaturized: false,
            inLiveResize: false
        )
        precondition(earlyGeometryOnRightDock == rightDock)
        precondition(machine.isFilled)
        precondition(machine.restoreFrame == initial)

        let restored = machine.toggle(
            currentFrame: rightDock,
            workArea: rightDock,
            isFullScreen: false,
            isMiniaturized: false,
            isResizable: true
        )
        precondition(restored == initial)
        precondition(!machine.isFilled)
    }

    private static func verifyClampingWhenWorkAreaShrinks() {
        let initial = WorkAreaRect(x: 420, y: 260, width: 1400, height: 900)
        let largeWorkArea = WorkAreaRect(x: 0, y: 64, width: 1920, height: 1136)
        let compactWorkArea = WorkAreaRect(x: 0, y: 80, width: 1280, height: 720)

        var machine = WorkAreaZoomMachine(initialFrame: initial, initialWorkArea: largeWorkArea)
        let filled = machine.toggle(
            currentFrame: initial,
            workArea: largeWorkArea,
            isFullScreen: false,
            isMiniaturized: false,
            isResizable: true
        )
        precondition(filled == largeWorkArea)

        let adapted = machine.reconcileWorkAreaChange(
            currentFrame: largeWorkArea,
            workArea: compactWorkArea,
            isFullScreen: false,
            isMiniaturized: false
        )
        precondition(adapted == compactWorkArea)

        let restored = machine.toggle(
            currentFrame: compactWorkArea,
            workArea: compactWorkArea,
            isFullScreen: false,
            isMiniaturized: false,
            isResizable: true
        )
        precondition(restored == WorkAreaRect(x: 0, y: 80, width: 1280, height: 720))
        precondition(!machine.isFilled)
    }

    private static func verifyManualDragAndLiveResizeDisengage() {
        let initial = WorkAreaRect(x: 150, y: 110, width: 1380, height: 880)
        let workArea = WorkAreaRect(x: 0, y: 70, width: 1728, height: 1009)
        var machine = WorkAreaZoomMachine(initialFrame: initial, initialWorkArea: workArea)

        _ = machine.toggle(
            currentFrame: initial,
            workArea: workArea,
            isFullScreen: false,
            isMiniaturized: false,
            isResizable: true
        )
        precondition(machine.isFilled)

        let dragged = WorkAreaRect(x: 42, y: 95, width: 1728, height: 1009)
        let dragResult = machine.observeExternalGeometry(
            currentFrame: dragged,
            previousFrame: workArea,
            workArea: workArea,
            isFullScreen: false,
            isMiniaturized: false,
            inLiveResize: false
        )
        precondition(dragResult == nil)
        precondition(!machine.isFilled)
        precondition(machine.restoreFrame == dragged)

        _ = machine.toggle(
            currentFrame: dragged,
            workArea: workArea,
            isFullScreen: false,
            isMiniaturized: false,
            isResizable: true
        )
        precondition(machine.isFilled)

        let resized = WorkAreaRect(x: 0, y: 70, width: 1480, height: 920)
        let resizeResult = machine.observeExternalGeometry(
            currentFrame: resized,
            previousFrame: workArea,
            workArea: workArea,
            isFullScreen: false,
            isMiniaturized: false,
            inLiveResize: true
        )
        precondition(resizeResult == nil)
        precondition(!machine.isFilled)
        precondition(machine.restoreFrame == resized)
    }

    private static func verifyExternalAnimationPreservesRestoreFrame() {
        let initial = WorkAreaRect(x: 160, y: 120, width: 1380, height: 880)
        let midTick = WorkAreaRect(x: 80, y: 96, width: 1554, height: 943)
        let workArea = WorkAreaRect(x: 0, y: 72, width: 1728, height: 1007)

        var machine = WorkAreaZoomMachine(initialFrame: initial, initialWorkArea: workArea)
        _ = machine.observeExternalGeometry(
            currentFrame: midTick,
            previousFrame: initial,
            workArea: workArea,
            isFullScreen: false,
            isMiniaturized: false,
            inLiveResize: false
        )
        precondition(!machine.isFilled)
        precondition(machine.lastNormalFrame == initial)

        _ = machine.observeExternalGeometry(
            currentFrame: workArea,
            previousFrame: midTick,
            workArea: workArea,
            isFullScreen: false,
            isMiniaturized: false,
            inLiveResize: false
        )
        precondition(machine.isFilled)
        precondition(machine.restoreFrame == initial)
    }

    private static func verifyFullScreenAndNonResizableGuards() {
        let initial = WorkAreaRect(x: 160, y: 120, width: 1380, height: 880)
        let workArea = WorkAreaRect(x: 0, y: 72, width: 1728, height: 1007)
        var machine = WorkAreaZoomMachine(initialFrame: initial, initialWorkArea: workArea)

        precondition(
            machine.toggle(
                currentFrame: initial,
                workArea: workArea,
                isFullScreen: true,
                isMiniaturized: false,
                isResizable: true
            ) == nil
        )
        precondition(
            machine.toggle(
                currentFrame: initial,
                workArea: workArea,
                isFullScreen: false,
                isMiniaturized: true,
                isResizable: true
            ) == nil
        )
        precondition(
            machine.toggle(
                currentFrame: initial,
                workArea: workArea,
                isFullScreen: false,
                isMiniaturized: false,
                isResizable: false
            ) == nil
        )
        precondition(!machine.isFilled)
    }
}
