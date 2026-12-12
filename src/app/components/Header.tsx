import { memo } from 'react'
import type { Appearance } from '../appearance'
import { AppearanceMenu } from './AppearanceMenu'
import { DiceIcon } from './icons'

interface HeaderProps {
  appearance: Appearance
  onAppearanceChange: (patch: Partial<Appearance>) => void
}

export const Header = memo(function Header({ appearance, onAppearanceChange }: HeaderProps) {
  return (
    <header className="topbar">
      <a className="brand" href="/">
        <span className="brand__mark"><DiceIcon /></span>
        <span translate="no">RNG Chords</span>
      </a>
      <span className="speaker" aria-hidden="true" />
      <nav className="topbar__nav" aria-label="Site">
        <a href="/about/">About</a>
      </nav>
      <AppearanceMenu appearance={appearance} onChange={onAppearanceChange} />
    </header>
  )
})
