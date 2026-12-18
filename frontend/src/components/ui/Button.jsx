import { cn } from '../../lib/utils';

export function Button({ className, variant = 'secondary', size = 'md', type = 'button', ...props }) {
  return <button type={type} className={cn('btn', variant, size, className)} {...props} />;
}
