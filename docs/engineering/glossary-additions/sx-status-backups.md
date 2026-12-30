# Status screen: backups and exports

## 7.4 Interface

| French                                                                   | English                                                                                                                                          | IDs                  |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------- |
| — (écran d'état : sauvegardes, titre de la rubrique et libellés)         | Backups / Last backup / Kind / Size / Cause of the failure / Newest stored backup / Stored backups                                               | TRV-46, TRV-50       |
| — (même rubrique : taille d'une sauvegarde)                              | {size} MB                                                                                                                                        | TRV-50, IHM-13       |
| — (même rubrique : nombre de sauvegardes conservées, et nombre maximal)  | {n} stored, {kept} kept at most                                                                                                                  | TRV-50               |
| — (même rubrique : registre des sauvegardes dans le doute)               | An old backup could not be deleted, or its deletion could not be verified: it may still exist. The app tries again by itself.                    | CL-TRV-04, CL-DSN-07 |
| — (même rubrique : aucune sauvegarde encore, et ce qui fait la première) | No backup yet / The scheduled task makes the first one, and so does an update that changes the data structure.                                   | TRV-50, IHM-56       |
| — (écran d'état : exports, titre de la rubrique et libellés)             | Exports / Last full export / Last partial export                                                                                                 | TRV-46, TRV-52       |
| — (même rubrique : aucun export partiel encore)                          | No partial export yet.                                                                                                                           | TRV-52               |
| — (même rubrique : rappel d'export)                                      | Export reminder: your data has no recent full export. Download one below and keep it in a private place.                                         | TRV-54, CL-TRV-22    |
| — (même rubrique : avertissement au-dessus des liens)                    | An export holds all your data: keep it in a private place. It also keeps an event that you withdraw later: delete your earlier exports yourself. | TRV-56               |
| — (même rubrique : à quoi sert chaque fichier)                           | The full export can rebuild the app. The four others open in a spreadsheet.                                                                      | TRV-52, TRV-53       |
| — (même rubrique : liens de téléchargement)                              | Download the full export / Download the players / Download the events / Download the cases / Download the profiles                               | TRV-52, IHM-70       |
