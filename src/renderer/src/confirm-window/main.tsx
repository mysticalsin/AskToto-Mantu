import { createRoot } from 'react-dom/client'
import { ConfirmWindowApp, type ConfirmWindowApi } from './ConfirmWindowApp'
import './confirm-window.css'

/** The connector confirm window's entry (G97). Its preload exposes `window.metisConfirm` and nothing of `window.toto`. */
const api = (window as unknown as { metisConfirm?: ConfirmWindowApi }).metisConfirm
const host = document.getElementById('root')
if (host && api) createRoot(host).render(<ConfirmWindowApp api={api} />)
