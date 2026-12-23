/* Test-only entry: the app's CSS loads first and Tailwind after it, in the order
   the desktop entry (src/renderer/main.tsx) loads them, so a utility wins a tie
   of equal weight against a plain rule. */
import './main';
import '../../src/renderer/styles.css';
import '../../src/renderer/cowork/styles/tailwind.css';
import '../../src/renderer/cowork/styles/skin-8bit.css';
