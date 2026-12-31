import { PetStageView } from './views/PetStageView';
import { SettingsView } from './views/SettingsView';

async function bootstrap(): Promise<void> {
  const root = document.getElementById('app');
  if (!root) return;

  const initData = await window.petAPI.getInitData();
  const params = new URLSearchParams(window.location.search);

  if (params.get('view') === 'settings') {
    const settings = new SettingsView(root, initData);
    settings.mount();
  } else {
    const stage = new PetStageView(root, initData);
    await stage.mount();
  }
}

void bootstrap();
