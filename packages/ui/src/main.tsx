import 'jenni-core/tokens.css';
import 'jenni-core/base.css';
import 'jenni-core/components/primitives.css';
import 'jenni-core/components/grid.css';
import 'jenni-core/components/floating.css';
import 'jenni-core/components/control.css';
import 'jenni-core/components/accordion.css';
import 'jenni-core/components/alert-dialog.css';
import 'jenni-core/components/badge.css';
import 'jenni-core/components/bars.css';
import 'jenni-core/components/button.css';
import 'jenni-core/components/card.css';
import 'jenni-core/components/code-block.css';
import 'jenni-core/components/color-picker.css';
import 'jenni-core/components/context-menu.css';
import 'jenni-core/components/dialog.css';
import 'jenni-core/components/empty-state.css';
import 'jenni-core/components/field.css';
import 'jenni-core/components/icon.css';
import 'jenni-core/components/input.css';
import 'jenni-core/components/kbd.css';
import 'jenni-core/components/menu.css';
import 'jenni-core/components/number-input.css';
import 'jenni-core/components/resizable.css';
import 'jenni-core/components/segmented.css';
import 'jenni-core/components/select.css';
import 'jenni-core/components/separator.css';
import 'jenni-core/components/statusbar.css';
import 'jenni-core/components/switch.css';
import 'jenni-core/components/textarea.css';
import 'jenni-core/components/toast.css';
import 'jenni-core/components/tooltip.css';
import './styles.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
