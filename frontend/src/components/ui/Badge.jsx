import { Droplet, Zap } from 'lucide-react';
import { cn } from '../../lib/utils';

export function ResourceIcon({ type }) {
  const water = type === 'water';
  const Icon = water ? Droplet : Zap;
  return (
    <span className={'resource ' + type} role="img" aria-label={water ? 'Вода' : 'Электроэнергия'}>
      <Icon size={21} fill="currentColor" strokeWidth={1.5} />
    </span>
  );
}

export function Badge({ tone = 'neutral', className, children, dot = true }) {
  return (
    <span className={cn('badge', tone, className)}>
      {dot && <i />}
      {children}
    </span>
  );
}
