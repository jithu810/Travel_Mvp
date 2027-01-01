import { startProgress } from '@/lib/navigation/progress';

export function onRouterTransitionStart(url: string) { startProgress(url); }
