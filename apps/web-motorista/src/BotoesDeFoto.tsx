import type { ChangeEvent } from 'react';

/**
 * Câmera ou galeria. A galeria não é conveniência: com `capture`, o Android
 * pode matar o app enquanto a câmera está aberta e a foto não fica em lugar
 * nenhum. Tirada pela câmera do celular, ela já está salva quando ele volta
 * aqui para escolhê-la — e, se o app morrer de novo, continua lá.
 */
export function BotoesDeFoto({
  rotuloCamera,
  ocupado = false,
  aoAbrirCamera,
  aoEscolher,
}: {
  rotuloCamera: string;
  ocupado?: boolean;
  /** Antes de sair para a câmera: a última chance de anotar o pedido. */
  aoAbrirCamera: () => void;
  aoEscolher: (arquivo: File) => void;
}) {
  function escolher(evento: ChangeEvent<HTMLInputElement>) {
    const arquivo = evento.target.files?.[0];
    // Limpa o input: escolher o mesmo arquivo de novo deve disparar o change.
    evento.target.value = '';
    if (arquivo) aoEscolher(arquivo);
  }
  return (
    <>
      <label className="foto-botao">
        {ocupado ? 'guardando…' : `📷 ${rotuloCamera}`}
        <input
          type="file"
          accept="image/*"
          capture="environment"
          hidden
          disabled={ocupado}
          onClick={aoAbrirCamera}
          onChange={escolher}
        />
      </label>
      <label className="foto-botao galeria">
        🖼 Escolher da galeria
        <input type="file" accept="image/*" hidden disabled={ocupado} onChange={escolher} />
      </label>
    </>
  );
}
