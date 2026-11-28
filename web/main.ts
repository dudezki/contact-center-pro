import { createApp } from 'vue';
import App from './App.vue';
import { vCards } from './cards';
import './style.css';

createApp(App).directive('cards', vCards).mount('#app');
