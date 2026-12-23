/* Test-only entry: Tailwind loads before the app's CSS, so a plain rule wins a
   tie of equal weight against a utility. */
import '../../src/renderer/cowork/styles/tailwind.css';
import './main';
