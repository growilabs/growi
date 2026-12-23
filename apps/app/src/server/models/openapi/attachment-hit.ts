/**
 * @swagger
 *
 *  components:
 *    schemas:
 *      SnippetSegment:
 *        description: One run of an attachment text excerpt; matched keywords are the highlighted runs
 *        type: object
 *        required: [text, highlighted]
 *        properties:
 *          text:
 *            type: string
 *            description: Plain text of the run (never HTML)
 *            example: quarterly
 *          highlighted:
 *            type: boolean
 *            description: Whether the run is a matched keyword
 *            example: true
 *
 *      AttachmentHit:
 *        description: An attachment whose extracted text matched the search keyword
 *        type: object
 *        required:
 *          - attachmentId
 *          - pageId
 *          - fileName
 *          - originalName
 *          - fileFormat
 *          - fileSize
 *          - snippets
 *          - pageNumber
 *          - label
 *        properties:
 *          attachmentId:
 *            $ref: '#/components/schemas/ObjectId'
 *          pageId:
 *            $ref: '#/components/schemas/ObjectId'
 *          fileName:
 *            type: string
 *            description: Stored file name
 *            example: 5ae5fccfc5577b0004dbd8ac.pdf
 *          originalName:
 *            type: string
 *            description: File name at upload time
 *            example: report.pdf
 *          fileFormat:
 *            type: string
 *            description: MIME type
 *            example: application/pdf
 *          fileSize:
 *            type: number
 *            description: File size in bytes
 *            example: 102400
 *          snippets:
 *            type: array
 *            items:
 *              $ref: '#/components/schemas/SnippetSegment'
 *          pageNumber:
 *            type: number
 *            nullable: true
 *            description: Page or slide number of the hit; null when the format has none
 *            example: 3
 *          label:
 *            type: string
 *            nullable: true
 *            description: Sheet name or similar label of the hit; null when the format has none
 *            example: Sheet1
 */

export {};
