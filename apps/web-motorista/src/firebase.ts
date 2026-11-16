import { initializeApp, onLog } from 'firebase/app';
import { getAuth } from 'firebase/auth';
import {
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
} from 'firebase/firestore';
import { getStorage } from 'firebase/storage';
import { firebaseConfig } from '@rota/shared';
import { ehAvisoDeCacheEmMemoria, marcarCacheEmMemoria } from './cacheOffline';

const app = initializeApp(firebaseConfig);

export const auth = getAuth(app);

/** Fotos de referência (RF-21) — upload tem fila própria em OPFS (seção 12). */
export const storage = getStorage(app);

// O SDK não falha quando o cache persistente não abre: avisa no console e passa
// a guardar a fila offline na MEMÓRIA. Ouvido aqui, antes do primeiro uso do
// Firestore (a configuração do cache é preguiçosa), vira a faixa da tela.
onLog(
  (registro) => {
    if (ehAvisoDeCacheEmMemoria(registro.message)) marcarCacheEmMemoria();
  },
  { level: 'warn' },
);

/**
 * Firestore com cache local persistente (seção 12, camada 2): é o que permite
 * ao app responder do aparelho quando a rede some — a pré-carga da rota
 * publicada acontece por estas mesmas leituras, ainda no Wi-Fi da base.
 *
 * Gerenciador de VÁRIAS abas: no de aba única (o padrão), a segunda aba do app
 * (o PWA instalado e o mesmo endereço aberto no Chrome) não consegue o cache e
 * o SDK cai, calado, para a memória — as confirmações sem sinal daquela aba
 * somem quando ela fecha.
 */
export const db = initializeFirestore(app, {
  localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }),
});
