#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { assertWindowsSignature } from './windows-signatures.mjs';

const report = JSON.parse(readFileSync(process.argv[2], 'utf8'));
assertWindowsSignature(report);
console.log(`Publisher pin OK: ${report.signerSubject}`);
