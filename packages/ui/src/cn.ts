import { type ClassValue, clsx } from 'clsx';
import { twMerge } from 'tailwind-merge';

/** Joins class names. When two of them set the same thing, the last one wins. */
export const cn = (...classes: ClassValue[]): string => twMerge(clsx(classes));
