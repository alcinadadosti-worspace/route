import { useState, type ChangeEvent } from 'react';
import { CameraNoApp } from './CameraNoApp';

/**
 * Câmera ou galeria. A câmera abre DENTRO do app (ver `CameraNoApp`): a do
 * celular fazia o Android matar o app, e a foto não ficava em lugar nenhum. A
 * galeria continua ao lado: o que foi fotografado fora daqui já está salvo.
 */
export function BotoesDeFoto({
  rotuloCamera,
  ocupado = false,
  aoAbrirCamera,
  aoDesistirDaCamera,
  aoEscolher,
}: {
  rotuloCamera: string;
  ocupado?: boolean;
  /** Antes de ligar a câmera: a última chance de anotar o pedido. */
  aoAbrirCamera?: () => void;
  /** Voltou sem foto: o app não morreu, e a anotação não pode dizer que sim. */
  aoDesistirDaCamera?: () => void;
  aoEscolher: (foto: Blob) => void;
}) {
  const [cameraAberta, setCameraAberta] = useState(false);

  function escolher(evento: ChangeEvent<HTMLInputElement>) {
    const arquivo = evento.target.files?.[0];
    // Limpa o input: escolher o mesmo arquivo de novo deve disparar o change.
    evento.target.value = '';
    if (arquivo) aoEscolher(arquivo);
  }

  return (
    <>
      <button
        type="button"
        className="foto-botao"
        disabled={ocupado}
        onClick={() => {
          aoAbrirCamera?.();
          setCameraAberta(true);
        }}
      >
        {ocupado ? 'guardando…' : `📷 ${rotuloCamera}`}
      </button>
      <label className="foto-botao galeria">
        🖼 Escolher da galeria
        <input type="file" accept="image/*" hidden disabled={ocupado} onChange={escolher} />
      </label>
      {cameraAberta && (
        <CameraNoApp
          aoFotografar={(foto) => {
            setCameraAberta(false);
            aoEscolher(foto);
          }}
          aoFechar={() => {
            setCameraAberta(false);
            aoDesistirDaCamera?.();
          }}
        />
      )}
    </>
  );
}
