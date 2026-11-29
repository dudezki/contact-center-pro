import { createApp } from 'vue';
import App from './App.vue';
import { vCards } from './cards';
import './style.css';
import { startScrollbars } from './scrollbars';
import { startTheme } from './theme';

startTheme();
startScrollbars();

createApp(App).directive('cards', vCards).mount('#app');
