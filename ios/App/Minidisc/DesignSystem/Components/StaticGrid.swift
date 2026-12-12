import SwiftUI

/// A non-lazy grid for short collections inside a ScrollView (Library's Pinned and
/// Recently Added). LazyVGrid estimates the height of rows it hasn't built yet and
/// re-estimates as they appear, which made the Library page drift on its own.
/// This lays every cell out up front, so the content height never changes under you.
///
/// `columns` fixes the column count; otherwise as many columns as fit at `minimum`
/// width, each at most `maximum` wide (like `GridItem.adaptive`).
nonisolated struct StaticGrid: Layout {
    var columns: Int? = nil
    var minimum: CGFloat = 140
    var maximum: CGFloat = .infinity
    var spacing: CGFloat

    private func metrics(width: CGFloat) -> (count: Int, width: CGFloat) {
        let count = columns ?? max(1, Int((width + spacing) / (minimum + spacing)))
        let cell = (width - spacing * CGFloat(count - 1)) / CGFloat(count)
        return (count, max(0, min(cell, maximum)))
    }

    private func rowHeights(_ subviews: Subviews, count: Int, cell: CGFloat) -> [CGFloat] {
        stride(from: 0, to: subviews.count, by: count).map { start in
            subviews[start..<min(start + count, subviews.count)]
                .map { $0.sizeThatFits(ProposedViewSize(width: cell, height: nil)).height }
                .max() ?? 0
        }
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width = proposal.width ?? (minimum * 2 + spacing)
        let (count, cell) = metrics(width: width)
        let rows = rowHeights(subviews, count: count, cell: cell)
        let height = rows.reduce(0, +) + spacing * CGFloat(max(0, rows.count - 1))
        return CGSize(width: width, height: height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        let (count, cell) = metrics(width: bounds.width)
        let rows = rowHeights(subviews, count: count, cell: cell)
        var y = bounds.minY
        for (row, height) in rows.enumerated() {
            for column in 0..<count {
                let index = row * count + column
                guard index < subviews.count else { break }
                let x = bounds.minX + CGFloat(column) * (cell + spacing)
                subviews[index].place(at: CGPoint(x: x, y: y), anchor: .topLeading,
                                      proposal: ProposedViewSize(width: cell, height: nil))
            }
            y += height + spacing
        }
    }
}
