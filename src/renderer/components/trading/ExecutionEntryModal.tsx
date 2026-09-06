import { PortfolioLedgerModal } from './PortfolioLedgerModal';

interface ExecutionEntryModalProps {
  open: boolean;
  onClose: () => void;
  onSaved: () => void;
  defaultAccountId?: string;
  defaultPlanId?: string | null;
}

/** 所有手工成交入口共用同一套流水表单和保存逻辑。 */
export function ExecutionEntryModal(props: ExecutionEntryModalProps): React.JSX.Element {
  return <PortfolioLedgerModal {...props} />;
}
