import { createRoot } from 'react-dom/client'
import { CoachEdge } from './CoachEdge'
import { installQualityTier } from '../lib/quality-tier'
import '../styles.css'
import '../styles/coach-edge.css'

installQualityTier()
createRoot(document.getElementById('root')!).render(<CoachEdge />)
