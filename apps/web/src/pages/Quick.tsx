import { useNavigate } from 'react-router'
import { QuickNoteBox } from '../components/quickNote/QuickNote'
import { OfflineUploads } from '../lib/offline/OfflineUploads'
import { ToastContainer } from '../components/Toast'

/** `/quick`: the note alone, from the shortcut of the installed app (docs/adr/3043-*). Closing it goes to the app. */
export function Quick() {
  const navigate = useNavigate()
  return (
    <main className="qn-page">
      <OfflineUploads />
      <QuickNoteBox full onClose={() => navigate('/', { replace: true })} />
      <ToastContainer />
    </main>
  )
}
