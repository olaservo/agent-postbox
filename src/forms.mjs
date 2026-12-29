import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'

// Only a local operator can define form prompts and allowed values.
const choices = z.array(z.string().trim().min(1).max(120)).min(2).max(30)
  .refine(values => new Set(values).size === values.length)
const formSchema = z.record(z.string().min(1).max(300), choices)

export function readForms(folder) {
  try {
    return formSchema.parse(JSON.parse(readFileSync(join(folder, 'forms.json'), 'utf8')))
  } catch (error) {
    if (error.code === 'ENOENT') return {}
    throw new Error('Invalid forms.json. Expected a map of questions to distinct choices.')
  }
}

export function supportsForms(capabilities) {
  const modes = capabilities?.elicitation
  return modes != null && (modes.form != null || Object.keys(modes).length === 0)
}

export function questionForm(message, options) {
  return {
    method: 'elicitation/create',
    params: {
      mode: 'form', message,
      requestedSchema: {
        type: 'object', required: ['answer'],
        properties: { answer: { type: 'string', title: 'Your answer', enum: options } }
      }
    }
  }
}
