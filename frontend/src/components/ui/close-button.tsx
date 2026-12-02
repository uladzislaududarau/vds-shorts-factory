import {X} from 'lucide-react';
import type {ButtonHTMLAttributes} from 'react';
import {tr} from '../../i18n';

type Props=Pick<ButtonHTMLAttributes<HTMLButtonElement>,'onClick'|'disabled'>&{label?:string};

export function CloseButton({label=tr("Закрыть"),onClick,disabled}:Props){
 return <button type="button" className="close-button" aria-label={label} onClick={onClick} disabled={disabled}>
  <X size={18} strokeWidth={1.75} aria-hidden="true"/>
 </button>;
}
