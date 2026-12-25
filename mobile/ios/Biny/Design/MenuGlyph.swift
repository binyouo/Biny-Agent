import SwiftUI
import UIKit

/// Glyphs for menus that repeat one on many rows. A toolbar's menu is built
/// whole, closed or not, on every pass over the page, and a symbol named
/// there is looked up again for each row: herdr's New Tab lists every space
/// under every agent, 120 folders a tab switch (PM-394).
@MainActor
enum MenuGlyph {
    static let folderImage = UIImage(systemName: "folder")
    static let folder = folderImage.map { Image(uiImage: $0) } ?? Image(systemName: "folder")
}
