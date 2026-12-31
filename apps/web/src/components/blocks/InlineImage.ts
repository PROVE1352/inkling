// The picture inside a table cell (docs/adr/2953-*): an inline atom with the address and name of a file.
// The config and the address rules are shared with the server schema (@inkling/shared inlineImage.ts). It
// is as wide as the cell lets it be (index.css), a click opens the image viewer (CollabEditor.tsx), and
// Backspace and Delete take it away like a letter. How it gets into a cell: lib/cellImages.ts.
import { createInlineContentSpec } from '@blocknote/core'
import { inlineImageConfig, inlineImageSrc, readsInlineImages } from '@inkling/shared'
import { t } from '../../i18n'

export const inlineImageSpec = readsInlineImages(
  createInlineContentSpec(inlineImageConfig, {
    render: (inline) => {
      const { url, name } = inline.props
      const dom = document.createElement('span')
      dom.className = 'nd-inline-image'
      const src = inlineImageSrc(url)
      if (!src) {
        // an address nobody could resolve (an import), or one a page may not load
        dom.classList.add('nd-inline-image-off')
        dom.textContent = name || t('imageViewer.untitled')
        return { dom }
      }
      const img = document.createElement('img')
      img.className = 'nd-inline-image-img'
      img.src = src
      img.alt = name
      img.draggable = false
      dom.appendChild(img)
      return { dom }
    },
  }),
)
