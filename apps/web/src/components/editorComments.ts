import { createContext, useContext } from 'react'

/** Can this editor's blocks take comments? The page body: yes. Row templates, previews: they have no comments. */
export const EditorComments = createContext(false)
export const useEditorComments = () => useContext(EditorComments)
