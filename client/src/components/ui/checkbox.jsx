import { forwardRef } from 'react';
import { cn } from '@/lib/utils';

const Checkbox = forwardRef(function Checkbox({ className, ...props }, ref) {
  return (
    <input
      ref={ref}
      type="checkbox"
      className={cn('h-4 w-4 rounded border-input text-primary focus:ring-ring', className)}
      {...props}
    />
  );
});

export { Checkbox };
