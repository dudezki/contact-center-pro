import { createApp } from 'vue';
import App from './App.vue';
import { vCards } from './cards';
import './style.css';
import { startTheme } from './theme';

startTheme();

createApp(App).directive('cards', vCards).mount('#app');
