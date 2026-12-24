// Material Design 3 components (Google's Material Web) and the Material Symbols icons used.
import '@material/web/button/filled-button.js';
import '@material/web/button/filled-tonal-button.js';
import '@material/web/button/outlined-button.js';
import '@material/web/button/text-button.js';
import '@material/web/iconbutton/icon-button.js';
import '@material/web/icon/icon.js';
import '@material/web/slider/slider.js';
import '@material/web/switch/switch.js';
import '@material/web/chips/chip-set.js';
import '@material/web/chips/filter-chip.js';
import '@material/web/chips/assist-chip.js';

import add from '@material-symbols/svg-400/rounded/add.svg?raw';
import close from '@material-symbols/svg-400/rounded/close.svg?raw';
import settings from '@material-symbols/svg-400/rounded/settings.svg?raw';
import straighten from '@material-symbols/svg-400/rounded/straighten.svg?raw';
import pause from '@material-symbols/svg-400/rounded/pause.svg?raw';
import play from '@material-symbols/svg-400/rounded/play_arrow.svg?raw';
import explore from '@material-symbols/svg-400/rounded/explore.svg?raw';
import schedule from '@material-symbols/svg-400/rounded/schedule.svg?raw';
import download from '@material-symbols/svg-400/rounded/download.svg?raw';
import info from '@material-symbols/svg-400/rounded/info.svg?raw';

const ICONS: Record<string, string> = { add, close, settings, straighten, pause, play, explore, schedule, download, info };

/** Fill every <md-icon data-icon="name"> with its SVG (no icon font to download). */
export function fillIcons(root: ParentNode = document): void {
  root.querySelectorAll<HTMLElement>('md-icon[data-icon]').forEach((el) => {
    el.innerHTML = ICONS[el.dataset.icon!] ?? '';
  });
}
