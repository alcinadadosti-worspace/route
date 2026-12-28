/** App à parte, com unidade e registro próprios: aqui só se abre. */
const LINK_CHECKLIST = 'https://checklistveicular-4x6q.onrender.com';

/**
 * Checklist do veículo, feito ao sair e ao voltar da rota. Abre POR CIMA, como o
 * WhatsApp: trocar de página aqui dentro tiraria a rota da tela, e embutido num
 * quadro ele dividiria com o mapa a memória que o Android já nos cobra.
 *
 * É atalho, não trava: este app não sabe se o checklist foi feito.
 */
export function ChecklistVeicular({ texto }: { texto: string }) {
  return (
    <a className="checklist-veicular" href={LINK_CHECKLIST} target="_blank" rel="noreferrer">
      🚚 {texto}
    </a>
  );
}
