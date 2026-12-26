# Models and usage limits

## Diagnosing an unavailable model

Check the server's model listing before suggesting a change to billing. The gateway can disable a model for several reasons.

| Evidence | What to check |
| --- | --- |
| `model_restricted` | An organization policy blocks the model. Ask an administrator to review the policy |
| Exhausted allowance, budget or balance | Check which resource the next turn can spend. A paid-only model cannot use remaining free tokens. The router may use either resource |
| Empty or stored catalog | Check provider connectivity. A stored list can lack labels and supported efforts |
| Unreachable usage endpoint | Treat the balance as unknown. An older server may lack the endpoint |

Trust MindsHub-specific reasons only from the configured MindsHub host. Preserve known availability on a failed refresh. A temporarily unavailable saved model can be omitted for the next turn without clearing the user's preference. An explicit switch back to defaults uses `reset_picks` to clear the saved choice.

## Operator-managed web deployments

[Web UI visibility](web.md) and provider testing are independent. The Python [SPA wrapper](../scripts/spa_wrapper.py) reads these container settings at runtime. Recreate the container and reload the page after a change.

| Setting | Effect |
| --- | --- |
| `COWORK_PROVIDER_TESTS_ENABLED=false` | Skip automatic provider probes. Saving still validates configuration. Desktop and static hosting keep probes enabled |
| `COWORK_MODEL_PICKER` | For deployments with MindsHub UI off, use `off` to hide the picker, `default` to start each new chat on the operator's models, or `open` to remember the last choice until reload |
| `COWORK_MODEL_EFFORTS` | JSON map of model IDs to lists of lowercase effort names. Requires the picker. For the operator default, only efforts shared by planning and coding are available |

The operator default sends no explicit model. Reasoning effort applies to planning and coding calls. The router chooses independently.
