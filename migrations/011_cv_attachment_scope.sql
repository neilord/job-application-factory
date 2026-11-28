-- A selector for the uploader container of an attachment that the page took
-- over ('uploaded' mode). Submit requires the CV's filename inside that
-- container. NULL for 'input' mode and for attachments made before this
-- column; a legacy 'uploaded' attachment must be attached again to submit.
ALTER TABLE attempts ADD COLUMN cv_attachment_scope TEXT;
