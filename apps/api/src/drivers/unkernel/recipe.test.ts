/** Wasm templates read the Dockerfile container templates take, and refuse what a wasm machine can't do, saying why. */
import { describe, expect, it } from 'vitest'
import { recipeOf } from './recipe.js'

describe('a wasm template', () => {
  it('reads FROM, RUN (both forms, continued lines) and ENV', () => {
    expect(
      recipeOf({
        dockerfile:
          'FROM debian:13\n# tools\nRUN apt-get update && \\\n  apt-get install -y chromium\nRUN ["sh", "-c", "echo hi"]\nENV BROWSER=/usr/bin/chromium MODE="headless new"\nENV OLD style',
      }),
    ).toEqual({
      distro: 'debian',
      run: ['apt-get update && apt-get install -y chromium', 'sh -c echo hi'],
      env: { BROWSER: '/usr/bin/chromium', MODE: 'headless new', OLD: 'style' },
    })
    expect(recipeOf({ image: 'alpine:3.24' })).toEqual({ distro: 'alpine', run: [], env: {} })
  })

  it('refuses another base, other instructions and several stages, naming the way out', () => {
    expect(() => recipeOf({ dockerfile: 'FROM python:3.13-slim\nRUN pip install pandas' })).toThrow(
      /FROM debian or FROM alpine.*not python:3.13-slim.*runtime "container"/,
    )
    expect(() => recipeOf({ dockerfile: 'FROM debian\nCOPY . /app' })).toThrow(/takes FROM, RUN and ENV; COPY/)
    expect(() => recipeOf({ dockerfile: 'FROM debian\nFROM alpine' })).toThrow(/one FROM/)
    expect(() => recipeOf({ dockerfile: 'RUN echo' })).toThrow(/starts with FROM/)
  })
})
