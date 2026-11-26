import { createRoot } from 'react-dom/client'
import { HomeApp } from './HomeApp'
import type { HomeApi } from './home-controller'
import './home.css'

/** The Home window's entry (G51). Its preload exposes `window.metisHome` and nothing of the overlay's `window.toto`. */
const api = (window as unknown as { metisHome?: HomeApi }).metisHome
const host = document.getElementById('root')
if (host && api) createRoot(host).render(<HomeApp api={api} />)
