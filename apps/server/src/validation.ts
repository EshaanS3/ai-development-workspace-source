import { z } from 'zod';

export const editablePath = z.string().max(120).regex(/^(?:[\w-]+\/)*[\w-]+(?:\.[\w-]+)+$/);
export const content = z.string().max(32_000);
