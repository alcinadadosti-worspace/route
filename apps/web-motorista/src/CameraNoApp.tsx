import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { dimensoesDaFoto, textoDoErroDaCamera } from './camera';

const LADO_MAXIMO = 1280;

/**
 * A câmera DENTRO do app, sem abrir a do celular.
 *
 * Com `<input capture>` o app vai para segundo plano enquanto a câmera do
 * sistema está na frente, e o Android o mata para dar memória a ela: a foto
 * volta para uma página que não existe mais. Confirmado em 28/12/2026 no
 * celular de Palmeira, também no Chrome. Aqui o app nunca sai da frente.
 *
 * `<dialog>` modal, e não uma div: fica por cima do mapa e da folha, e o
 * "voltar" do Android fecha a câmera em vez de fechar o app.
 */
export function CameraNoApp({ aoFotografar, aoFechar }: { aoFotografar: (foto: Blob) => void; aoFechar: () => void }) {
  const dialogoRef = useRef<HTMLDialogElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const [pronta, setPronta] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [tentativa, setTentativa] = useState(0);
  const [foto, setFoto] = useState<{ blob: Blob; url: string } | null>(null);
  const [capturando, setCapturando] = useState(false);
  const conferindo = foto !== null;
  /** Fechada por nós (foto usada, "Voltar"): o `close` que chega depois não é desistência. */
  const encerrandoRef = useRef(false);

  useEffect(() => {
    const dialogo = dialogoRef.current;
    encerrandoRef.current = false;
    if (dialogo && !dialogo.open) dialogo.showModal();
    return () => {
      encerrandoRef.current = true;
      dialogo?.close();
    };
  }, []);

  // Desligada enquanto ele confere a foto: a câmera ligada é a memória e a
  // bateria que faltam justamente no aparelho que matava o app.
  useEffect(() => {
    if (conferindo) return;
    let vivo = true;
    let fluxo: MediaStream | null = null;
    setPronta(false);
    setErro(null);
    const falhar = (e: unknown) => {
      if (!vivo) return;
      console.error('Falha na câmera', e);
      setPronta(false);
      setErro(textoDoErroDaCamera(e));
    };
    const abrir = async () => {
      if (!navigator.mediaDevices?.getUserMedia) throw { name: 'CameraIndisponivel' };
      const aberto = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
      });
      // Fechou enquanto o Android perguntava da permissão: sem isto a câmera
      // ficava ligada, com a luzinha acesa, sem tela nenhuma.
      if (!vivo) {
        aberto.getTracks().forEach((t) => t.stop());
        return;
      }
      fluxo = aberto;
      // Só dispara quando o SISTEMA encerra (ligação, app em segundo plano) —
      // o nosso `stop()` não o chama. Imagem congelada pareceria câmera boa.
      aberto.getVideoTracks()[0]?.addEventListener('ended', () => falhar({ name: 'CameraParou' }));
      const video = videoRef.current;
      if (!video) return;
      video.srcObject = aberto;
      await video.play();
    };
    abrir().catch(falhar);
    return () => {
      vivo = false;
      fluxo?.getTracks().forEach((t) => t.stop());
      if (videoRef.current) videoRef.current.srcObject = null;
    };
  }, [conferindo, tentativa]);

  useEffect(() => () => void (foto && URL.revokeObjectURL(foto.url)), [foto]);

  function fotografar() {
    const video = videoRef.current;
    if (!video || !video.videoWidth || capturando) return;
    setCapturando(true);
    const { largura, altura } = dimensoesDaFoto(video.videoWidth, video.videoHeight, LADO_MAXIMO);
    const canvas = document.createElement('canvas');
    canvas.width = largura;
    canvas.height = altura;
    canvas.getContext('2d')!.drawImage(video, 0, 0, largura, altura);
    canvas.toBlob(
      (blob) => {
        setCapturando(false);
        if (blob) setFoto({ blob, url: URL.createObjectURL(blob) });
        else setErro(textoDoErroDaCamera({ name: 'AbortError' }));
      },
      'image/jpeg',
      0.9,
    );
  }

  function escolherArquivo(evento: ChangeEvent<HTMLInputElement>) {
    const arquivo = evento.target.files?.[0];
    evento.target.value = '';
    if (arquivo) aoFotografar(arquivo);
  }

  return (
    <dialog
      ref={dialogoRef}
      className="camera-app"
      aria-label="Câmera"
      onCancel={(e) => {
        // Desistir do seletor de arquivos também dispara `cancel`, e ele sobe
        // até aqui: só o do próprio diálogo (o "voltar") fecha a câmera.
        if (e.target !== e.currentTarget) return;
        e.preventDefault();
        aoFechar();
      }}
      // O navegador pode fechar sem perguntar (dois "voltar" seguidos).
      onClose={(e) => {
        if (encerrandoRef.current) return;
        if (e.target === e.currentTarget && !e.currentTarget.open) aoFechar();
      }}
    >
      {foto ? (
        <img className="camera-imagem" src={foto.url} alt="Foto tirada" />
      ) : erro ? (
        <div className="camera-erro" role="alert">
          ⚠ {erro}
        </div>
      ) : (
        <video
          ref={videoRef}
          className="camera-imagem"
          playsInline
          muted
          onLoadedData={() => setPronta(true)}
        />
      )}
      <div className="camera-acoes">
        {foto ? (
          <>
            <button type="button" className="camera-principal" onClick={() => aoFotografar(foto.blob)}>
              ✔ Usar esta foto
            </button>
            <button type="button" onClick={() => setFoto(null)}>
              ↻ Tirar outra
            </button>
          </>
        ) : erro ? (
          <>
            <button type="button" className="camera-principal" onClick={() => setTentativa((n) => n + 1)}>
              ↻ Tentar de novo
            </button>
            {/* Sem a câmera do app, a do celular ainda serve à maioria dos
                aparelhos — e travar a foto seria pior que arriscar. */}
            <label className="foto-botao">
              📷 Usar a câmera do celular
              <input type="file" accept="image/*" capture="environment" hidden onChange={escolherArquivo} />
            </label>
          </>
        ) : (
          <button type="button" className="camera-principal" disabled={!pronta || capturando} onClick={fotografar}>
            {pronta ? '📷 Tirar foto' : 'abrindo a câmera…'}
          </button>
        )}
        <button type="button" onClick={aoFechar}>
          Voltar
        </button>
      </div>
    </dialog>
  );
}
