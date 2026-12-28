import { useEffect, useState } from 'react';
import { doc, updateDoc } from 'firebase/firestore';
import { getDownloadURL, ref } from 'firebase/storage';
import type { Cliente } from '@rota/shared';
import { auth, db, storage } from './firebase';
import { enfileirarFoto, redimensionarFoto } from './servicoFotos';
import { BotoesDeFoto } from './BotoesDeFoto';
import { apagarFachadaPendente, gravarFachadaPendente } from './fachadaPendente';
import { textoDoErroAoGuardar, useFilaDeFotos } from './filaDeFotos';

/**
 * Dossiê do local (RF-21): foto da fachada/referência e observação livre,
 * vinculadas ao CLIENTE — qualquer motorista que navegar até lá vê. Junto de
 * pin e trilha, completam o conhecimento do local.
 */
export function DossieLocal({ cliente }: { cliente: { id: string } & Cliente }) {
  const [observacoes, setObservacoes] = useState(cliente.observacoes);
  const [guardando, setGuardando] = useState(false);
  const [erroFoto, setErroFoto] = useState<string | null>(null);
  // Da fila de verdade, não do estado da tela: sobrevive ao app reaberto.
  const fotoNaFila = useFilaDeFotos().fachadas.includes(cliente.id);

  /** Se o Android matar o app agora, a lista pede a foto dela de novo na volta. */
  function lembrar(fase: 'camera' | 'guardando') {
    const uid = auth.currentUser?.uid;
    if (uid) gravarFachadaPendente({ uid, clienteId: cliente.id, nome: cliente.nome, fase });
  }

  async function aoEscolherFoto(arquivo: Blob) {
    setErroFoto(null);
    setGuardando(true);
    lembrar('guardando');
    try {
      const reduzida = await redimensionarFoto(arquivo);
      await enfileirarFoto(cliente.id, reduzida);
      navigator.vibrate?.(80);
    } catch (erro) {
      // Aparelho sem OPFS/canvas: melhor avisar do que perder a foto calado.
      console.error('Falha ao guardar a foto', erro);
      setErroFoto(textoDoErroAoGuardar(erro));
    } finally {
      // Guardada, ou com o erro na tela: não há o que retomar.
      apagarFachadaPendente(cliente.id);
      setGuardando(false);
    }
  }

  function salvarObservacoes() {
    // Fila offline do Firestore, como toda escrita de campo.
    updateDoc(doc(db, 'clientes', cliente.id), { observacoes }).catch((erro) =>
      console.error('Falha ao sincronizar observações', erro),
    );
    navigator.vibrate?.(80);
  }

  const temFoto = Boolean(cliente.fotoReferenciaPath) || fotoNaFila;

  return (
    <div className="dossie">
      {cliente.fotoReferenciaPath && (
        <FotoReferencia caminho={cliente.fotoReferenciaPath} alt={`Referência de ${cliente.nome}`} />
      )}
      {fotoNaFila && <div className="dossie-fila">📷 Foto guardada no celular, esperando envio</div>}
      {erroFoto && <div className="dossie-fila">⚠ {erroFoto}</div>}
      <BotoesDeFoto
        rotuloCamera={temFoto ? 'Trocar foto de referência' : 'Fotografar referência do local'}
        ocupado={guardando}
        aoAbrirCamera={() => lembrar('camera')}
        aoDesistirDaCamera={() => apagarFachadaPendente(cliente.id)}
        aoEscolher={(arquivo) => void aoEscolherFoto(arquivo)}
      />
      {/* O LIMITE É DE REGRA, não de gosto: `firestore.rules` recusa observação
          com 2000 caracteres ou mais. Sem este teto, o motorista escreveria um
          texto longo, a escrita seria rejeitada no servidor, o catch engoliria o
          erro e o botão "Salvar" ficaria ali para sempre — ele tocando, e nada
          gravando. 1000 sobra para uma referência de local. */}
      <textarea
        className="dossie-obs"
        value={observacoes}
        onChange={(e) => setObservacoes(e.target.value)}
        placeholder="Observações do local (portão azul, entrar pela lateral…)"
        maxLength={1000}
        rows={2}
      />
      {observacoes !== cliente.observacoes && (
        <button className="dossie-salvar" onClick={salvarObservacoes}>
          Salvar observações
        </button>
      )}
    </div>
  );
}

/**
 * Miniatura da foto de referência. A resolução da URL passa pelo service
 * worker (cache do Storage), então funciona offline depois da primeira
 * visualização; se falhar sem rede, tenta de novo quando ela voltar.
 */
export function FotoReferencia({ caminho, alt }: { caminho: string; alt: string }) {
  const [url, setUrl] = useState<string | null>(null);

  useEffect(() => {
    let ativo = true;
    // Zera antes de resolver: reaproveitado com outro `caminho`, o componente
    // mostraria a foto do cliente ANTERIOR até a URL nova chegar — e esta foto é
    // como o motorista reconhece a casa. A errada faz ele bater no portão errado.
    setUrl(null);
    const resolver = () => {
      getDownloadURL(ref(storage, caminho))
        .then((u) => {
          if (ativo) setUrl(u);
        })
        .catch(() => {});
    };
    resolver();
    window.addEventListener('online', resolver);
    return () => {
      ativo = false;
      window.removeEventListener('online', resolver);
    };
  }, [caminho]);

  if (!url) return null;
  return <img className="foto-referencia" src={url} alt={alt} loading="lazy" />;
}
